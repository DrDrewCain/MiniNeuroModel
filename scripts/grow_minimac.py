from __future__ import annotations

from dataclasses import replace

import torch

from src.model.llm import ModelConfig


def wider_config(config: ModelConfig, ff: int) -> ModelConfig:
    if (config.expert_counts or not config.tie_embeddings or config.ff_type!="swiglu" or config.norm_type!="rmsnorm"
            or config.bias or config.dropout or config.attention_dropout or ff<config.d_ff):
        raise ValueError("Only tied, bias-free SwiGLU RMSNorm checkpoints can be widened")
    return replace(config,d_model=2*config.d_model,num_query_heads=2*config.num_query_heads,
                   num_kv_heads=2*config.num_kv_heads,d_ff=ff)


def widen_matrix(source: torch.Tensor, height: int, width: int, rng: torch.Generator) -> torch.Tensor:
    """Repeat output features. Split input contributions unequally, summing exactly to the parent."""
    h,w=source.shape
    if width<w or height<h:
        raise ValueError("Widening cannot remove features")
    rows=torch.arange(height)%h
    parent=source.index_select(0,rows)
    out=source.new_empty((height,width))
    # Each row has its own split. Duplicate units can diverge on the first gradient step.
    for start in range(0,width,w):
        n=min(width-start,w)
        v=out[:,start:start+n]
        rest=parent[:,:n]
        left=(width-start)//w
        extra=(width-start)%w
        if left<=1 and not extra or left==0:
            v.copy_(rest)
        else:
            shares=torch.arange(n).lt(extra).to(torch.float32)+left
            v.uniform_(.73,1.27,generator=rng)
            v.div_(shares)
            v[:,shares==1]=1
            v.mul_(rest)
            rest.sub_(v)
    return out


def grow(state: dict[str,torch.Tensor], config: ModelConfig, ff: int, seed: int) -> tuple[ModelConfig,dict[str,torch.Tensor]]:
    new=wider_config(config,ff)
    if not torch.equal(state["token_embedding.weight"],state["lm_head.weight"]):
        raise ValueError("Input and output embeddings must match")
    rng=torch.Generator().manual_seed(seed)
    result={}
    for key,w in state.items():
        if key=="lm_head.weight":
            continue
        if key=="token_embedding.weight":
            result[key]=w.repeat(1,2)
        elif key=="norm.weight":
            result[key]=w.repeat(2)*.5
        elif w.ndim==1 and key.endswith("_norm.weight"):
            result[key]=w.repeat(2)
        elif w.ndim==2 and key.startswith("layers."):
            height=ff if key.endswith(("feed_forward.w1.weight","feed_forward.w3.weight")) else 2*w.shape[0]
            width=ff if key.endswith("feed_forward.w2.weight") else 2*w.shape[1]
            result[key]=widen_matrix(w,height,width,rng)
        else:
            raise ValueError(f"Unexpected parameter {key}")
    result["lm_head.weight"]=result["token_embedding.weight"]
    return new,result


def main() -> None:
    raise SystemExit("Dense widening adds parameters without a trial. Its added width has no separable weights "
                     "to route to or ablate, so it cannot earn its place under the held-out rule. "
                     "Grow through scripts/train_sparse.py, where every split must pass a trial.")


if __name__=="__main__":
    main()
