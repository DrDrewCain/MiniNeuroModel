"""Extract and check the MiniMac 07 output slice used for movement words."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import torch

from scripts.language_runtime import BPETokenizer, load_base, sha256, tokenizer_hashes
from scripts.robot_data import ROOT
from src.continual.sensor_stream import FEATURES, SONAR, Frame, SensorModel, motion_features

PROMPT = "The robot is moving"
WORDS = (" forward", " left", " right", " hard")


@torch.no_grad()
def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, default=Path("checkpoints/general-next-token-07/model.pt"))
    parser.add_argument("--tokenizer", type=Path, required=True)
    parser.add_argument("--data", type=Path, default=ROOT)
    parser.add_argument("--check", type=Path, help="Verify a sonar audit against the full MiniMac output layer")
    args = parser.parse_args()
    torch.set_num_threads(1)
    tok = BPETokenizer.load(str(args.tokenizer))
    model = load_base(args.model, tok)
    encoded = [tok.encode(word) for word in WORDS]
    if any(len(seq) != 1 for seq in encoded) or len({seq[0] for seq in encoded}) != 4:
        raise ValueError("Movement words must be distinct vocabulary tokens")
    ids = [seq[0] for seq in encoded]
    _, _, states = model(torch.tensor([tok.encode(PROMPT)]), output_hidden_states=True)
    if states is None or model.config.d_model <= FEATURES or model.lm_head.bias is not None:
        raise ValueError("Incompatible language checkpoint")
    # Reserve the final 73 readout inputs for the current scan. The rest of the prompt is constant.
    hidden = states[-1][0, -1].clone()
    hidden[-FEATURES:] = 0
    initial = SensorModel(SONAR)
    initial.base_sha256 = sha256(args.model)
    initial.context = model.lm_head(hidden)[ids].tolist()
    initial.policy = model.lm_head.weight[ids, -FEATURES:].tolist()
    metadata = dict(prompt=PROMPT, words=WORDS, token_ids=ids, tokenizer=tokenizer_hashes(args.tokenizer),
                    width=hidden.numel(), initial=initial.state())
    path = args.data / "readout.json"
    if not args.check:
        args.data.mkdir(exist_ok=True, parents=True)
        path.write_text(json.dumps(metadata, allow_nan=False) + "\n")
        print(f"Saved {len(ids) * FEATURES} output weights from {hidden.numel()}-wide MiniMac to {path}")
        return

    saved = json.loads(path.read_bytes())
    if saved != json.loads(json.dumps(metadata)):
        raise ValueError("Readout does not match this tokenizer, prompt and base model")
    report = json.loads(args.check.read_bytes())
    if not report["events"]:
        raise ValueError("Expected at least one sonar observation")
    # Untie only this private in-memory output layer. Never edit the input embedding or disk checkpoint.
    model.lm_head.weight = torch.nn.Parameter(model.lm_head.weight.detach().clone(), requires_grad=False)
    probes = report["events"][::max(1, len(report["events"]) // 64)]
    features = []
    for event in probes:
        frame = Frame(event["seq"], tuple(event["sensors"]))
        frame.validate(SONAR)
        features.append(motion_features(frame.values))
    prompts = hidden.repeat(len(features), 1)
    prompts[:, -FEATURES:] = torch.tensor(features)
    result: dict = {"base_sha256": initial.base_sha256, "scans_checked": len(features), "tokens": ids}
    for key in ("initial", "final"):
        sensor = SensorModel.restore(report[key]["active"])
        if sensor.base_sha256 != initial.base_sha256 or sensor.context != initial.context:
            raise ValueError("Mismatched language readout")
        model.lm_head.weight[ids, -FEATURES:] = torch.tensor(sensor.policy)
        actual = model.lm_head(prompts)[:, ids].softmax(-1)
        expected = torch.tensor([sensor.action(x) for x in features])
        torch.testing.assert_close(actual, expected, atol=1e-5, rtol=1e-5)
        result[key + "_max_probability_error"] = float((actual - expected).abs().max())
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
