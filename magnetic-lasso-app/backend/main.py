import cv2
import numpy as np
import os
import shutil
from fastapi import FastAPI, UploadFile, File, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from typing import List
from skimage.graph import route_through_array

app = FastAPI()

# --- CORS SETUP (Crucial for Frontend/Backend communication) ---
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # In production, specify your frontend URL
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# --- GLOBAL STORE ---
# Stores the processed graph for the currently active image
current_session = {
    "cost_map": None,
    "img_shape": None # (height, width)
}

TEMP_DIR = "temp"
os.makedirs(TEMP_DIR, exist_ok=True)

# --- HELPER: COMPUTING MAGNETISM ---
def process_image_to_cost_map(image_path):
    """
    1. Load Image
    2. Grayscale & Blur
    3. Calculate Gradient Magnitude (Edges)
    4. Invert to create Cost Map (High Edge = Low Cost)
    """
    img = cv2.imread(image_path)
    if img is None:
        raise ValueError("Image not found")
    
    # Pre-processing
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    blurred = cv2.GaussianBlur(gray, (5, 5), 0)

    # Edge Detection (Gradient Magnitude)
    grad_x = cv2.Sobel(blurred, cv2.CV_64F, 1, 0, ksize=3)
    grad_y = cv2.Sobel(blurred, cv2.CV_64F, 0, 1, ksize=3)
    magnitude = np.sqrt(grad_x**2 + grad_y**2)

    # Normalization (0 to 1)
    max_val = np.max(magnitude)
    if max_val == 0: max_val = 1
    norm_mag = magnitude / max_val

    # Cost Function: Invert magnitude. 
    # Strong edge (1.0) -> Cost 0.0
    # Flat area (0.0) -> Cost 1.0
    # Adding a small epsilon ensures no zero-cost loops
    cost_map = 1.0 - norm_mag + 1e-5
    
    return cost_map, img.shape[:2]

# --- ENDPOINTS ---

@app.post("/upload")
async def upload_image(file: UploadFile = File(...)):
    try:
        file_location = os.path.join(TEMP_DIR, "current_image.png")
        
        # Save file locally
        with open(file_location, "wb+") as buffer:
            shutil.copyfileobj(file.file, buffer)
            
        # Process heavy math immediately
        cost_map, shape = process_image_to_cost_map(file_location)
        
        # Update State
        current_session["cost_map"] = cost_map
        current_session["img_shape"] = shape
        
        return {"status": "ready", "width": shape[1], "height": shape[0]}
        
    except Exception as e:
        print(f"Error: {e}")
        raise HTTPException(status_code=500, detail="Image processing failed")

class PathRequest(BaseModel):
    start_x: int
    start_y: int
    end_x: int
    end_y: int

@app.post("/get_path")
async def get_path(req: PathRequest):
    """
    Calculates the 'Magnetic' path between two points using the pre-computed cost map.
    Optimized to only look at a bounding box around the points.
    """
    if current_session["cost_map"] is None:
        raise HTTPException(status_code=400, detail="No image uploaded")

    h, w = current_session["img_shape"]
    
    # 1. Clamp coordinates to image boundaries
    sy, sx = np.clip(req.start_y, 0, h-1), np.clip(req.start_x, 0, w-1)
    ey, ex = np.clip(req.end_y, 0, h-1), np.clip(req.end_x, 0, w-1)

    # 2. Optimization: Crop the Cost Map (Bounding Box + Padding)
    # Dijkstra is slow on full 4K images, fast on small 200x200 chunks.
    pad = 50
    min_r, max_r = min(sy, ey) - pad, max(sy, ey) + pad
    min_c, max_c = min(sx, ex) - pad, max(sx, ex) + pad
    
    min_r, max_r = max(0, min_r), min(h, max_r)
    min_c, max_c = max(0, min_c), min(w, max_c)

    # Slice the graph
    sub_cost = current_session["cost_map"][min_r:max_r, min_c:max_c]

    # Adjust local coordinates relative to the slice
    local_start = (sy - min_r, sx - min_c)
    local_end = (ey - min_r, ex - min_c)

    try:
        # 3. Run Pathfinding (Scikit-Image MCP)
        # Returns list of (row, col)
        indices, weight = route_through_array(
            sub_cost, 
            local_start, 
            local_end, 
            fully_connected=True, # Allow diagonal movement
            geometric=True 
        )
        
        # 4. Convert back to Global (x, y) coordinates
        # Note: route_through_array returns (row/y, col/x)
        global_path = [{"x": int(c + min_c), "y": int(r + min_r)} for r, c in indices]
        
        return {"path": global_path}

    except Exception as e:
        # Fallback to straight line if pathfinding fails
        return {"path": [
            {"x": req.start_x, "y": req.start_y}, 
            {"x": req.end_x, "y": req.end_y}
        ]}