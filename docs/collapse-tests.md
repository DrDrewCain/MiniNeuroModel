# The two collapse tests

**Both collapse tests gave the predictor and the constant-velocity opponent the future: measured motion in collapse-01, and in collapse-02 future paces that are only offered when the path is clear. Their horizon and rollout-beats-opponent results are not clean. The verdicts on rank and spread (collapse or not) do not depend on actions, and stand.**

More precisely: rank, spread and the probe from the present are measured on the encoder alone, with no actions. But the encoder was trained beside a predictor that saw the future, so a clean rerun may still move them.

Why future paces leak: the rover decides its pace again every second (`STEER_S=1`, paces 1, 0.5 and 0 in `scripts/ground.js`). `paceFor` offers a pace below 1 only when `pathClear`. A pace below 1 at t+3 therefore says the path was clear at t+3.

## What was run

| | collapse-01 | collapse-02 |
|---|---|---|
| Data | `data/motion-smoke-01`, 18 episodes | `data/motion-smoke-02`, 18 episodes |
| Held out | boston, kyiv, mexico-city | boston, kyiv, mexico-city |
| Actions given to the predictor, t+1 to t+8 | measured speed, acceleration and turn | pace |
| Opponent's own travel | sum of the measured future speeds | top speed × sum of the future paces |
| Seeds | 7 (untrained: 7 and 8) | 7, 8 and 9 for EMA, SIGReg and untrained; 7 for the rest |
| Code | `scripts/collapse_experiment.py` at bb10596 and 18edb53 | the same after 9c64b4f |

## Verdicts

Rank counts as collapse below 4 and as healthy from 16. "Present" is the R² of a linear probe on the surroundings now, read from the encoder: the untrained encoder gets 0.34 to 0.41, and the raw inputs about 0.82.

| Variant | collapse-01 | collapse-02 |
|---|---|---|
| None | collapse (std fell to 0.13 of its peak; present 0.09) | collapse (0.13 of peak; present 0.14) |
| Stop-gradient | partial (rank 12.1) | collapse (rank 11.8; present 0.33, under untrained) |
| EMA | partial (rank 36.6; present 0.61) | partial in 3 of 3 seeds (rank 35 to 36; present 0.58 to 0.66) |
| SIGReg λ 0.05 | partial (rank 37.8; present 0.55) | partial in 3 of 3 seeds (rank 37 to 38; present 0.53 to 0.54) |
| VISReg | partial (rank 28.2; present 0.51) | partial (rank 28.6; present 0.53) |

No variant was healthy: none reached 0.9 of the raw inputs' present R². The horizons in collapse-02 (8 s for SIGReg in 3 of 3 seeds and EMA seed 9) are among the results that are not clean.

The clean follow-up is readouts-01 (`scripts/readouts_experiment.py`). By default every arm gets only the pace known at the anchor. One run with future paces sits in a separate folder, labelled leaky, to show how large the leak is.
