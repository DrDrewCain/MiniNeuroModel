"""CPU inference for the MiniMac camera readout, using only RGB-D pixels and fixed calibration."""
from __future__ import annotations

import numpy as np

from src.continual.robot_vision import CAMERA_Y, FOCAL, FRAME_BYTES, HEIGHT, PIXELS, WIDTH

CLASSES = ("background", "floor", "wall", "crate", "dock")
STRIDE = 4
LATENT = 64
OFFSETS = ((0,0),(-1,0),(1,0),(0,-1),(0,1),(-3,0),(3,0),(0,-3),(0,3))
CHANNELS = 6*len(OFFSETS)+2


def pixels(raw: bytes) -> tuple[np.ndarray, np.ndarray]:
    if len(raw) != FRAME_BYTES:
        raise ValueError("Expected one RGB-D frame")
    arrays = np.frombuffer(raw, np.uint8).reshape(2, HEIGHT, WIDTH, 4)[:, ::-1, 2::4, :][:, 2::4]
    rgb = arrays[0,:,:,:3].astype(np.float32)/255.
    z = (arrays[1,:,:,0].astype(np.float32)*256+arrays[1,:,:,1])/1000.
    return rgb, z


def features(rgb: np.ndarray, z: np.ndarray) -> np.ndarray:
    """Sample local appearance, height and relative range at nine image locations."""
    h, w = z.shape
    y, x = np.indices((h,w),dtype=np.float32)
    height = CAMERA_Y-(y*STRIDE+2.5-HEIGHT/2)*z/FOCAL
    base = np.concatenate((rgb, np.minimum(z/5,2)[...,None], (z>0)[...,None],
                           np.clip(height,-1,2)[...,None]),axis=-1)
    padded = np.pad(base,((3,3),(3,3),(0,0)),mode="edge")
    parts = [padded[3+dy:3+dy+h,3+dx:3+dx+w] for dx,dy in OFFSETS]
    result: np.ndarray = np.concatenate([*parts,(x/w)[...,None],(y/h)[...,None]],axis=-1).reshape(-1,CHANNELS)
    return result


def predict(x: np.ndarray, model: dict[str, np.ndarray]) -> np.ndarray:
    hidden = np.maximum(0,x @ model["input"] + model["bias"])
    visual = hidden @ model["projection"] + model["offset"]
    logits = (visual @ model["head"] + model["prior"]) / np.sqrt(
        (np.sum(visual**2,axis=1,keepdims=True)+model["norm_sq"])/model["width"]+model["eps"])
    mass = np.exp(logits-logits.max(axis=1,keepdims=True))
    probability: np.ndarray = mass/mass.sum(axis=1,keepdims=True)
    return probability


def classify(raw: bytes, model: dict[str, np.ndarray]) -> dict:
    probs = predict(features(*pixels(raw)),model)
    labels = probs.argmax(axis=1)
    confidence = probs.max(axis=1)
    # Keep uncertain regions out of the visible labels. Missing depth is still reported separately.
    confident = confidence >= .75
    labels[~confident] = len(CLASSES)
    return dict(labels=labels.tolist(), counts=np.bincount(labels,minlength=len(CLASSES)+1).tolist(),
                classes=[*CLASSES,"uncertain"], confidence=float(confidence.mean()))


def reference(raw: bytes) -> np.ndarray:
    if len(raw) != PIXELS:
        raise ValueError("Invalid reference mask")
    labels: np.ndarray = np.frombuffer(raw,np.uint8).reshape(HEIGHT,WIDTH)[::-1][2::4,2::4].flatten()
    return labels
