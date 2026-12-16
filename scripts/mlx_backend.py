"""Apple GPU continuation of the tied MiniMac checkpoint with PyTorch import and export."""
from __future__ import annotations

from functools import partial
from collections.abc import Callable
from pathlib import Path

import mlx.core as mx
import mlx.nn as nn
import mlx.optimizers as optim
import numpy as np
import torch

from src.model.llm import ModelConfig

Weights = dict[str, mx.array]


def from_torch(state: dict[str, torch.Tensor], config: ModelConfig) -> Weights:
    if (config.bias or config.dropout or config.attention_dropout or config.norm_type != "rmsnorm"
            or config.ff_type != "swiglu" or not config.tie_embeddings):
        raise ValueError("Expected a tied RMSNorm/SwiGLU model without biases or dropout")
    if not torch.equal(state["lm_head.weight"], state["token_embedding.weight"]):
        raise ValueError("Input and output embeddings differ")
    weights = {k: mx.array(v.detach().float().cpu().numpy()) for k, v in state.items()
               if k != "lm_head.weight"}
    mx.eval(weights)
    return weights


def save_weights(weights: Weights, config: ModelConfig, path: Path, metadata: dict[str, object] | None = None) -> None:
    state = {k: torch.from_numpy(np.array(w, dtype=np.float32, copy=True)) for k, w in weights.items()}
    state["lm_head.weight"] = state["token_embedding.weight"]
    tmp = path.with_suffix(".partial")
    content: dict[str, object] = {"config": vars(config), "model_state_dict": state}
    if metadata is not None:
        content["training"] = metadata
    torch.save(content, tmp)
    tmp.replace(path)


def forward(params: Weights, ids: mx.array, config: ModelConfig, mixed: bool = False) -> mx.array:
    if ids.ndim != 2 or not 0 < ids.shape[1] <= config.max_seq_len:
        raise ValueError("Expected a batch within the context window")
    dtype = mx.bfloat16 if mixed else mx.float32
    embedding = params["token_embedding.weight"].astype(dtype)
    x = embedding[ids]
    batch, length = ids.shape
    dim = config.head_dim

    def heads(values: mx.array, count: int) -> mx.array:
        return values.reshape(batch, length, count, dim).transpose(0, 2, 1, 3)

    def rotary(values: mx.array) -> mx.array:
        return mx.fast.rope(values, dim, traditional=False, base=config.rope_base, scale=1.0, offset=0)

    for layer in range(config.num_layers):
        prefix = f"layers.{layer}."
        def weight(key: str) -> mx.array:
            return params[prefix + key + ".weight"].astype(dtype)

        hidden = mx.fast.rms_norm(x, weight("attention_norm"), config.norm_eps)
        q = heads(hidden @ weight("attention.q_proj").T, config.num_query_heads)
        k = heads(hidden @ weight("attention.k_proj").T, config.num_kv_heads)
        v = heads(hidden @ weight("attention.v_proj").T, config.num_kv_heads)
        context = mx.fast.scaled_dot_product_attention(rotary(q), rotary(k), v, scale=dim ** -0.5,
                                                       mask="causal")
        joined = context.transpose(0, 2, 1, 3).reshape(batch, length, config.d_model)
        x = x + joined @ weight("attention.o_proj").T
        hidden = mx.fast.rms_norm(x, weight("ffn_norm"), config.norm_eps)
        gate = nn.silu(hidden @ weight("feed_forward.w1").T)
        x = x + (gate * (hidden @ weight("feed_forward.w3").T)) @ weight("feed_forward.w2").T
    return (mx.fast.rms_norm(x, params["norm.weight"].astype(dtype), config.norm_eps) @ embedding.T).astype(mx.float32)


def objective(weights: Weights, rows: mx.array, config: ModelConfig, mixed: bool = True) -> mx.array:
    logits = forward(weights, rows[:, :-1], config, mixed)
    result: mx.array = nn.losses.cross_entropy(logits, rows[:, 1:], reduction="mean")
    return result


def trainer(params: Weights, config: ModelConfig, loss_function: Callable[..., mx.array] = objective):
    optimizer = optim.AdamW(learning_rate=0.0, betas=(0.9, 0.95), weight_decay=0.1, bias_correction=True)
    optimizer.init(params)
    mx.eval(optimizer.state)
    gradient = mx.value_and_grad(partial(loss_function, config=config))

    @partial(mx.compile, inputs=optimizer.state, outputs=optimizer.state)
    def step(weights: Weights, rows: mx.array, lr: mx.array) -> tuple[Weights, mx.array, mx.array]:
        loss, grads = gradient(weights, rows)
        grads, norm = optim.clip_grad_norm(grads, 1.0)
        optimizer.learning_rate = lr
        return optimizer.apply_gradients(grads, weights), loss, norm

    return step, optimizer
