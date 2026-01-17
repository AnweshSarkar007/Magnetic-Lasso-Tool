// --- CONFIG & STATE ---
const API_URL = "http://localhost:8000";
let state = {
    tab: 'source',     // 'source' or 'comp'
    scale: 1.0,
    pan: { x: 0, y: 0 },
    isPanning: false,
    lastMouse: { x: 0, y: 0 },
    // Lasso Data
    anchors: [],       // Fixed points
    currentPath: [],   // Live preview path
    fullPath: [],      // Completed loop coordinates
    isClosed: false,
    clipboard: null    // Image bitmap
};

// --- DOM ELEMENTS ---
const wrapper = document.getElementById('canvasWrapper');
const cSrcImg = document.getElementById('cSrcImg');
const cSrcUI = document.getElementById('cSrcUI');
const cComp = document.getElementById('cComp');

// Contexts
const ctxSrcImg = cSrcImg.getContext('2d');
const ctxSrcUI = cSrcUI.getContext('2d');
const ctxComp = cComp.getContext('2d');

// Initialize Comp Canvas size
cComp.width = 3000; cComp.height = 3000;


// --- 1. CORE: ZOOM & PAN ---
function updateTransform() {
    wrapper.style.transform = `translate(${state.pan.x}px, ${state.pan.y}px) scale(${state.scale})`;
    document.getElementById('zoomLabel').innerText = Math.round(state.scale * 100) + "%";
}

function zoom(delta) {
    const newScale = Math.max(0.1, Math.min(5.0, state.scale + delta));
    state.scale = newScale;
    updateTransform();
}

// Mouse Wheel Zoom
document.getElementById('viewport').addEventListener('wheel', (e) => {
    if(e.ctrlKey) {
        e.preventDefault();
        zoom(e.deltaY > 0 ? -0.1 : 0.1);
    }
});

// Panning Logic (Space + Drag or Middle Mouse)
document.getElementById('viewport').addEventListener('mousedown', (e) => {
    if (e.button === 1 || e.getModifierState("Space")) {
        state.isPanning = true;
        state.lastMouse = { x: e.clientX, y: e.clientY };
    } else {
        if(state.tab === 'source') handleLassoClick(e);
    }
});

window.addEventListener('mousemove', (e) => {
    // Pan
    if (state.isPanning) {
        const dx = e.clientX - state.lastMouse.x;
        const dy = e.clientY - state.lastMouse.y;
        state.pan.x += dx;
        state.pan.y += dy;
        state.lastMouse = { x: e.clientX, y: e.clientY };
        updateTransform();
        return;
    }
    
    // Lasso Hover
    if (state.tab === 'source' && !state.isClosed) handleLassoHover(e);
});

window.addEventListener('mouseup', () => state.isPanning = false);


// --- 2. UPLOAD IMAGE ---
document.getElementById('fileInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if(!file) return;

    // Load locally for display
    const img = new Image();
    img.onload = () => {
        cSrcImg.width = img.width;
        cSrcImg.height = img.height;
        cSrcUI.width = img.width;
        cSrcUI.height = img.height;
        ctxSrcImg.drawImage(img, 0, 0);
        
        // Reset View
        state.scale = 1.0; state.pan = {x: 0, y: 0};
        state.anchors = []; state.fullPath = []; state.isClosed = false;
        updateTransform();
        drawUI();
    };
    img.src = URL.createObjectURL(file);

    // Upload to Backend
    const formData = new FormData();
    formData.append('file', file);
    document.getElementById('status').innerText = "Processing Magnetism...";
    
    try {
        await fetch(`${API_URL}/upload`, { method: 'POST', body: formData });
        document.getElementById('status').innerText = "Magnetism Ready";
    } catch(err) {
        console.error(err);
        document.getElementById('status').innerText = "Backend Error";
    }
});


// --- 3. MAGNETIC LASSO LOGIC ---

// Helper: Convert Screen Coord -> Image Coord
function getImgCoord(e) {
    const rect = wrapper.getBoundingClientRect();
    return {
        x: Math.round((e.clientX - rect.left) / state.scale),
        y: Math.round((e.clientY - rect.top) / state.scale)
    };
}

async function handleLassoClick(e) {
    const pt = getImgCoord(e);

    // Check if closing loop (click near start)
    if (state.anchors.length > 0) {
        const start = state.anchors[0];
        const dist = Math.hypot(pt.x - start.x, pt.y - start.y);
        if (dist < 10 / state.scale) {
            closeLoop();
            return;
        }
    }

    // Add Anchor
    state.anchors.push(pt);
    
    // If not first point, freeze the "live wire" path into fullPath
    if(state.currentPath.length > 0) {
        state.fullPath.push(...state.currentPath);
    }
    state.currentPath = []; 
    drawUI();
}

// Throttling API calls (prevent lag)
let lastReq = 0;
async function handleLassoHover(e) {
    if (state.anchors.length === 0) return;
    
    const now = Date.now();
    if (now - lastReq < 30) return; // 30ms throttle
    lastReq = now;

    const pt = getImgCoord(e);
    const lastAnchor = state.anchors[state.anchors.length - 1];

    try {
        const res = await fetch(`${API_URL}/get_path`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
                start_x: lastAnchor.x, start_y: lastAnchor.y,
                end_x: pt.x, end_y: pt.y
            })
        });
        const data = await res.json();
        state.currentPath = data.path; // List of {x, y}
        drawUI();
    } catch(err) { console.error(err); }
}

function drawUI() {
    ctxSrcUI.clearRect(0, 0, cSrcUI.width, cSrcUI.height);

    ctxSrcUI.lineWidth = 2;
    ctxSrcUI.lineCap = 'round';
    ctxSrcUI.lineJoin = 'round';

    // 1. Draw solidified path
    if (state.fullPath.length > 0 || state.anchors.length > 0) {
        ctxSrcUI.strokeStyle = '#00ff00'; // Green
        ctxSrcUI.beginPath();
        
        // Start at first anchor
        if(state.anchors[0]) ctxSrcUI.moveTo(state.anchors[0].x, state.anchors[0].y);
        
        // Trace full frozen path
        state.fullPath.forEach(p => ctxSrcUI.lineTo(p.x, p.y));
        ctxSrcUI.stroke();
    }

    // 2. Draw Live Wire (Yellow)
    if (state.currentPath.length > 0) {
        ctxSrcUI.strokeStyle = 'yellow';
        ctxSrcUI.beginPath();
        const start = state.anchors[state.anchors.length - 1];
        ctxSrcUI.moveTo(start.x, start.y);
        state.currentPath.forEach(p => ctxSrcUI.lineTo(p.x, p.y));
        ctxSrcUI.stroke();
    }

    // 3. Draw Anchors (Dots)
    ctxSrcUI.fillStyle = 'red';
    state.anchors.forEach(p => {
        ctxSrcUI.beginPath();
        ctxSrcUI.arc(p.x, p.y, 3 / state.scale + 1, 0, Math.PI * 2);
        ctxSrcUI.fill();
    });
}

function closeLoop() {
    state.isClosed = true;
    state.currentPath = [];
    
    // Connect last point to first
    // (Ideally we call backend one last time, here we just lineTo)
    state.fullPath.push(state.anchors[0]); 
    drawUI();
    
    // Enable Copy
    document.getElementById('btnCopy').disabled = false;
    document.getElementById('status').innerText = "Loop Closed. Ready to Copy.";
}


// --- 4. COPY & PASTE ---

document.getElementById('btnCopy').addEventListener('click', async () => {
    // We need to extract the pixels inside state.fullPath
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = cSrcImg.width;
    tempCanvas.height = cSrcImg.height;
    const tCtx = tempCanvas.getContext('2d');

    // 1. Create Path Mask
    tCtx.beginPath();
    if(state.anchors[0]) tCtx.moveTo(state.anchors[0].x, state.anchors[0].y);
    state.fullPath.forEach(p => tCtx.lineTo(p.x, p.y));
    tCtx.closePath();
    tCtx.clip(); // Mask!

    // 2. Draw Image into Mask
    tCtx.drawImage(cSrcImg, 0, 0);

    // 3. Trim Transparent Pixels (Simplified: Just store the whole canvas)
    // For a real app, you'd calculate bounding box here.
    state.clipboard = tempCanvas;

    document.getElementById('btnPaste').disabled = false;
    document.getElementById('status').innerText = "Copied to Clipboard!";
});

document.getElementById('btnPaste').addEventListener('click', () => {
    if(!state.clipboard) return;
    
    setTab('comp');
    // Paste at center of current view (approx)
    // We just paste at (100, 100) for prototype simplicity
    ctxComp.drawImage(state.clipboard, 100, 100);
    document.getElementById('status').innerText = "Pasted!";
});

// --- UTILS ---
window.setTab = (t) => {
    state.tab = t;
    document.querySelectorAll('.workspace').forEach(e => e.classList.remove('active'));
    document.getElementById('tab-'+t).classList.add('active');
    
    document.querySelectorAll('.tab').forEach(e => e.classList.remove('active'));
    // Simple logic to highlight tab text
    const idx = t === 'source' ? 0 : 1;
    document.querySelectorAll('.tab')[idx].classList.add('active');
};