"""Train selected MiniMac vocabulary rows, final RMSNorm and an RGB-D encoder on local 3D frames."""
from __future__ import annotations

import argparse
import copy
import json
import time
from hashlib import sha256
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from scripts.language_runtime import BPETokenizer, load_base, tokenizer_hashes
from scripts.robot_data import ROOT
from src.continual.camera_readout import CHANNELS, CLASSES, LATENT, features, pixels, predict, reference
from src.continual.robot_vision import FRAME_BYTES

WORDS = (" background", " floor", " wall", " box", " dock")
PROMPT = "The robot camera sees a"


class CameraHead(nn.Module):
    """Exactly the selected MiniMac logits after replacing the final 64 inputs to RMSNorm."""

    context: torch.Tensor

    def __init__(self, hidden: torch.Tensor, norm: nn.Module, rows: torch.Tensor):
        super().__init__()
        self.register_buffer("context",hidden.detach().clone())
        self.norm = copy.deepcopy(norm).requires_grad_(True)
        self.rows = nn.Parameter(rows.detach().clone())
        self.encoder = nn.Sequential(nn.Linear(CHANNELS,96),nn.ReLU(),nn.Linear(96,LATENT))

    def terms(self) -> tuple[torch.Tensor,torch.Tensor,torch.Tensor]:
        weighted = self.rows*self.norm.weight
        prefix = self.context[:-LATENT]
        return weighted[:,-LATENT:].T, weighted[:,:-LATENT] @ prefix, prefix.square().sum()

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        head,prior,norm_sq = self.terms()
        visual = self.encoder(x)+self.context[-LATENT:]
        scale = torch.sqrt((visual.square().sum(1,keepdim=True)+norm_sq)/len(self.context)+self.norm.eps)
        return (visual @ head + prior)/scale

    @torch.no_grad()
    def export(self) -> dict[str,np.ndarray]:
        head,prior,norm_sq = self.terms()
        return dict(input=self.encoder[0].weight.T.numpy(),bias=self.encoder[0].bias.numpy(),
                    projection=self.encoder[2].weight.T.numpy(),offset=(self.encoder[2].bias+self.context[-LATENT:]).numpy(),
                    head=head.numpy(),prior=prior.numpy(),norm_sq=norm_sq.numpy(),
                    width=np.array(len(self.context),np.float32),eps=np.array(self.norm.eps,np.float32))


def dataset(root: Path, cases: list[dict], split: str, augment: bool=False) -> tuple[torch.Tensor,torch.Tensor]:
    rng = np.random.default_rng(5827)
    inputs,targets = [],[]
    for case in cases:
        if case["split"] != split:
            continue
        raw=(root/f"{case['id']:04}.bin").read_bytes()
        rgb,z=pixels(raw[:FRAME_BYTES])
        labels=reference(raw[FRAME_BYTES:])
        inputs.append(features(rgb,z))
        targets.append(labels)
        if augment:
            noise=rng.normal(0,.03,rgb.shape)
            rgb=np.clip(rgb*rng.uniform(.36,1.18)+noise,0,1).astype(np.float32)
            z[rng.random(z.shape)<.08]=0
            if rng.random()<.18:
                z.fill(0)
            inputs.append(features(rgb,z))
            targets.append(labels)
    return torch.from_numpy(np.concatenate(inputs)),torch.from_numpy(np.concatenate(targets)).long()


def metrics(target: torch.Tensor, pred: torch.Tensor) -> dict:
    matrix=torch.bincount(target*5+pred,minlength=25).reshape(5,5)
    tp=matrix.diag()
    precision=tp/matrix.sum(0).clamp_min(1)
    recall=tp/matrix.sum(1).clamp_min(1)
    iou=tp/(matrix.sum(1)+matrix.sum(0)-tp).clamp_min(1)
    return dict(samples=len(target), accuracy=float(tp.sum()/len(target)),miou=float(iou.mean()),
                confusion=matrix.tolist(),classes={c:dict(precision=float(precision[i]),recall=float(recall[i]),
                iou=float(iou[i]),support=int(matrix[i].sum())) for i,c in enumerate(CLASSES)})


@torch.no_grad()
def evaluate(net: CameraHead, x: torch.Tensor, y: torch.Tensor) -> tuple[dict,torch.Tensor]:
    logits=torch.cat([net(batch) for batch in x.split(8192)])
    pred=logits.argmax(1)
    result=metrics(y,pred)
    result["loss"]=float(F.cross_entropy(logits,y))
    return result,pred


def validate_split(cases: list[dict]) -> None:
    seen: dict[int,str]={}
    for i,row in enumerate(cases):
        split=row["split"]
        if row["id"]!=i or seen.setdefault(row["seed"],split)!=split:
            raise ValueError("Non-unique ID or layout leakage")
        if (row["family"] in ("maze","yard")) != (split in ("maze","yard")):
            raise ValueError("Held-out family leaked")


def write_status(root: Path, status: dict) -> None:
    path=root/"training.json"
    temp=path.with_suffix(".tmp")
    temp.write_text(json.dumps(status,allow_nan=False))
    temp.replace(path)


def main() -> None:
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frames",type=Path,default=ROOT/"frames")
    parser.add_argument("--tokenizer",type=Path,required=True)
    parser.add_argument("--model",type=Path,default=Path("checkpoints/general-next-token-07/model.pt"))
    parser.add_argument("--output",type=Path,required=True)
    parser.add_argument("--epochs",type=int,default=24)
    parser.add_argument("--wait",action="store_true")
    args=parser.parse_args()
    if not 1<=args.epochs<=100:
        parser.error("Use 1 to 100 epochs")
    args.output.mkdir(parents=True,exist_ok=False)
    torch.set_num_threads(3)
    torch.manual_seed(148)
    torch.use_deterministic_algorithms(True)
    cases=json.loads((args.frames/"manifest.json").read_bytes())
    validate_split(cases)
    base=json.loads((ROOT/"readout.json").read_bytes())
    from scripts.language_runtime import sha256 as file_hash
    if file_hash(args.model)!=base["initial"]["base_sha256"] or tokenizer_hashes(args.tokenizer)!=base["tokenizer"]:
        raise ValueError("Use the same MiniMac base and tokenizer as the movement model")
    tokenizer=BPETokenizer.load(str(args.tokenizer))
    encoded=[tokenizer.encode(w) for w in WORDS]
    if any(len(ids)!=1 for ids in encoded):
        raise ValueError("Expected single-token labels")
    ids=[row[0] for row in encoded]
    lm=load_base(args.model,tokenizer).requires_grad_(False)
    pre_norm=[]
    def remember(module, inputs):
        pre_norm.append(inputs[0][0,-1].clone())
    hook=lm.norm.register_forward_pre_hook(remember)
    with torch.no_grad():
        lm(torch.tensor([tokenizer.encode(PROMPT)]))
    hook.remove()
    net=CameraHead(pre_norm[0],lm.norm,lm.lm_head.weight[ids])
    initial=copy.deepcopy(net)
    optimizer=torch.optim.AdamW([dict(params=net.encoder.parameters(),lr=.004),
                                 dict(params=[net.rows],lr=.0008),
                                 dict(params=net.norm.parameters(),lr=.0004)],weight_decay=.0001)
    train_x,train_y=dataset(args.frames,cases,"train",True)
    val_x,val_y=dataset(args.frames,cases,"validation")
    weights=(torch.bincount(train_y).float().mean()/torch.bincount(train_y).clamp_min(1)).pow(.43)
    history: list[dict]=[]
    best: dict={}
    best_score=-1.
    saved_epoch=0
    order=torch.Generator().manual_seed(851)
    status: dict={}
    for epoch in range(args.epochs+1):
        if epoch:
            if epoch==1 and args.wait:
                print("READY",flush=True)
                input()
            for group,lr in zip(optimizer.param_groups,(.004,.0008,.0004),strict=True):
                group["lr"]=lr*(.12+.88*(1+np.cos(np.pi*(epoch-1)/args.epochs))/2)
            for idx in torch.randperm(len(train_y),generator=order).split(8192):
                optimizer.zero_grad(set_to_none=True)
                loss=F.cross_entropy(net(train_x[idx]),train_y[idx],weight=weights)
                if not torch.isfinite(loss):
                    raise ValueError("Nonfinite training loss")
                loss.backward()
                nn.utils.clip_grad_norm_(net.parameters(),1.,error_if_nonfinite=True)
                optimizer.step()
        val,pred=evaluate(net,val_x,val_y)
        history.append(dict(epoch=epoch,miou=val["miou"],loss=val["loss"],accuracy=val["accuracy"]))
        if val["miou"]>best_score:
            best_score=val["miou"]
            saved_epoch=epoch
            best=copy.deepcopy(net.state_dict())
        previews=[i for i,c in enumerate(cases) if c["split"]=="validation"]
        j=(epoch//3*7+6)%len(previews)
        status=dict(epoch=epoch,epochs=args.epochs,frames=sum(c["split"]=="train" for c in cases),
                    history=history,preview=dict(id=previews[j],prediction=pred.reshape(len(previews),-1)[j].tolist()))
        write_status(args.frames,status)
        print(epoch,round(val["miou"],4),round(val["loss"],4),flush=True)
    net.load_state_dict(best)
    del train_x,train_y
    report=dict(prompt=PROMPT,words=WORDS,token_ids=ids,base=base["initial"]["base_sha256"],
                selected_epoch=saved_epoch,history=history,
                frames={s:sum(r["split"]==s for r in cases) for s in ("train","validation","maze","yard")},
                manifest_sha256=sha256((args.frames/"manifest.json").read_bytes()).hexdigest(),
                trainable=sum(p.numel() for p in net.parameters()),row_delta=float((net.rows-initial.rows).detach().norm()),
                norm_delta=float((net.norm.weight-initial.norm.weight).detach().norm()))
    with torch.no_grad():
        sample=val_x[:960]
        hidden=net.context.expand(len(sample),-1).clone()
        hidden[:,-LATENT:]+=net.encoder(sample)
        lm.lm_head.weight=nn.Parameter(lm.lm_head.weight.detach().clone(),requires_grad=False)
        lm.lm_head.weight[ids]=net.rows
        lm.norm.load_state_dict(net.norm.state_dict())
        actual=lm.lm_head(lm.norm(hidden))[:,ids].softmax(1)
        edge=net.export()
        cpu=torch.from_numpy(predict(sample.numpy(),edge))
        torch.testing.assert_close(actual,cpu,atol=2e-5,rtol=2e-5)
        report["max_runtime_probability_error"]=float((actual-cpu).abs().max())
    for split in ("validation","maze","yard"):
        x,y=(val_x,val_y) if split=="validation" else dataset(args.frames,cases,split)
        baseline,_=evaluate(initial,x,y)
        final,preds=evaluate(net,x,y)
        edge_predictions=np.concatenate([predict(b.numpy(),edge).argmax(1) for b in x.split(8192)])
        report[split]=dict(before=baseline,after=final,edge_disagreements=int(np.count_nonzero(edge_predictions!=preds.numpy())))
        print(split,baseline["miou"],final["miou"],final["accuracy"],flush=True)
    torch.save(best,args.output/"camera.pt")
    np.savez(args.output/"camera.npz",**edge)
    report["edge_sha256"]=file_hash(args.output/"camera.npz")
    (args.output/"metrics.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n")
    write_status(args.frames,dict(status,complete=True))


if __name__=="__main__":
    main()
