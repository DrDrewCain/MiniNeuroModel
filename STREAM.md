# Continuing MiniMac on Apple silicon

The training backend uses MLX on the Mac. It exports tied PyTorch weights for
the CPU runtime. The only supported architecture here is the bias-free, tied
SwiGLU and RMSNorm model with no dropout used in checkpoint 05. The packaged
edge runtime does not depend on MLX.

## Reproduce the data split

Run the following from the source checkout in a Python 3.12 environment with
the project's PyTorch dependencies and `requirements-mlx.txt`. Set `DATA`
to the existing local data root. The commands below use new output paths.

```sh
python -m scripts.prepare_prose --root "$DATA" --output data/replay-prose
python -m scripts.prepare_stream --data-root "$DATA" \
  --dialogue data/replay-prose/dialogue.txt --output data/replay-stream
```

Each batch contains three WikiText rows, three FineWeb-Edu rows, one row of
prose from the new book collection and one row of dialogue from OpenAssistant.
Each row has 257 IDs and provides 256 training targets. The default 4,096
batches provide 8,388,608 targets.

The general corpora reuse checkpoint 03's 32 shard boundaries, skipping the
first quarter of each shard. The book corpus uses 30 other local Gutenberg
volumes. We hold out volumes 16, 36 and 120 for the new prose evaluation.
The manifest records the sampled byte ranges, source hashes and overlap
counts. Exact duplicate packed rows and those with a 32-token match to
validation or evaluation text are excluded. Earlier pretraining overlap is
unknown. The stream is deterministic. Regenerating it repeats the same data.

## Train and evaluate

```sh
python -m pytest -q tests/unit/test_mlx_backend.py tests/unit/test_stream.py
BASE=checkpoints/general-next-token-05/model.pt
OUT=checkpoints/replay-language
python -m scripts.train_stream --checkpoint "$BASE" --stream data/replay-stream \
  --output "$OUT"
python -m scripts.score_language --data-root "$DATA" --before "$BASE" \
  --after "$OUT/model.pt" --recall checkpoints/prefix-recall-01/recall.pt \
  --extra-prose --output "$OUT/comparison.json"
python -m scripts.probe_fluency --tokenizer "$DATA/tokenizers/wikitext_8k_byte_level" \
  --model "$BASE" --output "$OUT/greedy-before.json"
python -m scripts.probe_fluency --tokenizer "$DATA/tokenizers/wikitext_8k_byte_level" \
  --model "$OUT/model.pt" --output "$OUT/greedy-after.json"
```

The training job compares full-precision logits on a probe against the
original PyTorch implementation before updating weights. It uses bfloat16
compute with FP32 weights and optimizer state. Every 512 steps it evaluates
a separate validation set, updates `status.json`, and replaces the candidate
only if validation loss improves. `metrics.json` records the completed run.
The export contains model weights. A subsequent run starts a fresh optimizer.

The scores compare full-vocabulary CPU predictions using the same preceding
tokens in both runs. The optional recall feature is reported separately.
The probe measures repeated four-token spans in 20 greedy completions with
the same 64-token limit. It cannot evaluate factual correctness.

## Follow up with checkpoint 07

This stage starts with the selected 06 model in `$OUT`. It takes different
sections of the two general corpora and later pages of the same 30 books.
It rejects identical rows from 06 and checks all held-out 32-token windows
again. On alternating steps the batch contains four rows of WikiText or
FineWeb-Edu, three of the other source and one book row. The manifest gives
the candidate counts per source before alternating. The final stream has
10,752 rows of each general source and 3,072 book rows.

```sh
NEXT=checkpoints/replay-follow-up
python -m scripts.prepare_stream --data-root "$DATA" --dialogue data/replay-prose/dialogue.txt \
  --follow-up data/replay-stream --steps 3072 --output data/replay-follow-up
python -m scripts.train_stream --checkpoint "$OUT/model.pt" --stream data/replay-follow-up \
  --lr 0.000026 --output "$NEXT"
python -m scripts.score_language --data-root "$DATA" --before "$BASE" \
  --after "$NEXT/model.pt" --recall checkpoints/prefix-recall-01/recall.pt \
  --extra-prose --output "$NEXT/comparison.json"
python -m scripts.probe_fluency --tokenizer "$DATA/tokenizers/wikitext_8k_byte_level" \
  --model "$NEXT/model.pt" --output "$NEXT/greedy-07.json"
python -m scripts.probe_fluency --tokenizer "$DATA/tokenizers/wikitext_8k_byte_level" \
  --model "$NEXT/model.pt" --search --output "$NEXT/search-07.json"
```

The original combined external group contained a damaged Common Crawl
capture. Only the row for Gutenberg volume 11 is usable. New evaluations
name that single-source group `external_prose`. Removing the capture from
the overlap checks may also change the hashes of regenerated streams.

The original 05 scores were cached for the second comparison. The hashes
of the original model and the prefix recall weights were checked before
reusing them. The commands here compute both scores directly.

For the recorded release, the following commands combine the local
checkpoints, tests, two voice demos and measurements from their original
paths. `assemble_audit` writes a new file and refuses to overwrite one.
The verifier also works in the extracted CPU kit with its own tokenizer.

```sh
python -m pytest -q tests --junitxml=tests.xml
python -m scripts.assemble_audit --run online-language-07 \
  --streams data/stream-06 data/stream-07 --tests tests.xml
python -m scripts.verify_edge checkpoints/online-language-07/performance.json \
  --replay-run online-language-07 --tokenizer "$DATA/tokenizers/wikitext_8k_byte_level"
```

## Stream 08: a long run on never-sampled text

`inventory_sources` sizes every local file, replays the byte ranges each
earlier run read (checkpoints 01, 02, 03 and 05, streams 06 and 07 and the
prefix recall head) and scans each file for damage: invalid UTF-8, NUL and
control bytes, U+FFFD replacement characters and repeated long lines. The
damaged Stack Overflow capture fails the check. Checkpoint 04 left no
metrics, so the first quarter of every 2-42% shard of the general corpora
is blocked for it. The result is `data/stream-08/inventory.json`.

```sh
python -m scripts.inventory_sources --data-root "$DATA" --output data/stream-08/inventory.json
python -m scripts.prepare_fresh --data-root "$DATA" --output data/stream-08 --steps 24576 \
  --mix "wikitext.txt=3.5,fineweb-edu.txt=3.5,fresh-books.txt=0.5,dialogue.txt=0.5" \
  --prior data/stream-06 data/stream-07 --reference data/stream-07
```

The general corpora come from 42-63% of each file, which no recorded run
read. The books are 54 Gutenberg volumes that were never packed before;
the reserved volumes 11, 16, 36 and 120 are excluded. Dialogue comes from
40-90% of the cleaned OpenAssistant copy; stream 06 read only below 40%.
The builder stops if any span crosses a replayed earlier read. It skips
damaged lines and repeated long lines, drops rows identical to any row of
streams 06 and 07, drops rows sharing a 32-token window with any protected
row and drops rows sharing a 13-word span with the protected rows or with
the full text of the four reserved books. Protected rows are the fixed
test, the distributed test, the external and reserved-book prose, the
validation rows and the new wide validation rows. The manifest records
every span read and every count.

`batches.pt` keeps stream 07's 64 validation rows unchanged under
`validation`, so curves stay comparable and checkpoints are selected on
them. `validation_wide` adds 512 held-out rows from 86-90% of the general
corpora and the last 10% of the other sources. Training reports both.

## Long runs

`train_stream` now evaluates at every interval and then saves either the
new best weights to `model.pt` or the latest weights to `last.pt`, so the
directory never holds more than two exports. Each export carries its step,
tokens seen and validation scores under `training`. `status.json` is
rewritten after every save with the step, tokens seen, tokens per second,
training loss, both validation sets and the best step. A killed run
therefore leaves a loadable `model.pt` whose own scores match the status.
Ctrl-C or SIGTERM finishes the current step, marks the status as
interrupted and exits. Before every save the job checks that the export
would leave at least `--min-free-gb` (3 GB by default) free; otherwise it
marks the status as stopped and exits without writing. `--warmup` sets the
warmup length explicitly, `--steps` stops early, `--rows` joins stored
steps into larger batches, and `--skip` leaves out steps already trained
when restarting from `model.pt` or `last.pt` with a fresh optimizer.

## Rate sweep and the stream 08 run

Every sweep arm starts from checkpoint 07 and trains on the first steps of
stream 08 with a fresh optimizer. The 256-step arms warm up for 32 steps;
the longer arms use the default warmup. `data/stream-08/lr-sweep.json`
records each arm's command, trajectory, final scores and speed. The arms'
weights were deleted after their metrics were saved.

```sh
for LR in 0.000026 0.00006 0.00012 0.00025 0.0005; do
  python -m scripts.train_stream --checkpoint checkpoints/general-next-token-07/model.pt \
    --stream data/stream-08 --steps 256 --interval 64 --warmup 32 --lr "$LR" --output "sweep/lr-$LR"
done
for LR in 0.000026 0.00006 0.00012 0.00025; do
  python -m scripts.train_stream --checkpoint checkpoints/general-next-token-07/model.pt \
    --stream data/stream-08 --steps 1536 --interval 256 --lr "$LR" --output "sweep/long-lr-$LR"
done
```

| Steps | Peak rate | Validation loss | Accuracy | Wide loss | Wide accuracy | Tokens/s |
|---|---|---|---|---|---|---|
| 0 (07) | | 3.6145 | 35.50% | 3.7146 | 35.02% | |
| 256 | 2.6e-5 | 3.6105 | 35.72% | 3.7071 | 35.08% | 3,131 |
| 256 | 6e-5 | 3.6164 | 35.46% | 3.7138 | 35.04% | 2,713 |
| 256 | 1.2e-4 | 3.6321 | 35.33% | 3.7305 | 34.77% | 1,942 |
| 256 | 2.5e-4 | 3.6702 | 34.95% | 3.7671 | 34.28% | 2,078 |
| 256 | 5e-4 | 3.7384 | 34.27% | 3.8374 | 33.38% | 2,041 |
| 1,536 | 2.6e-5 | 3.5832 | 35.97% | 3.6775 | 35.37% | 2,372 |
| 1,536 | 6e-5 | 3.5663 | 36.03% | 3.6578 | 35.65% | 3,091 |
| 1,536 | 1.2e-4 | 3.5491 | 36.27% | 3.6376 | 35.85% | 3,102 |
| 1,536 | 2.5e-4 | 3.5467 | 36.22% | 3.6218 | 35.94% | 2,971 |

All arms used 8 rows of 256 targets per step. Validation is stream 07's 64
rows (16,384 targets); the wide set is 512 held-out rows (131,072 targets).
Throughput depended on the other jobs on the machine more than on the
arm: the same configuration ran between 1,486 and 5,734 tokens/s today.
Joining stored steps into 16 or 32 rows did not raise tokens per second
(5,734, 5,685 and 5,536 for 8, 16 and 32 rows on the quietest pass), so
the run keeps 8 rows.

At 256 steps the lowest rate wins and every higher rate ends worse than
the parent: restarting the annealed checkpoint with a fresh optimizer
costs more the higher the rate. At 1,536 steps the order reverses and each
higher rate is better on both validation sets. 2.5e-4 is best on the wide
set by 0.016 and on its WikiText and FineWeb-Edu rows by 0.012 and 0.022;
on the 64 validation rows it ties 1.2e-4. A longer run moves the best rate
up, so the run uses 2.5e-4; this extrapolates from a 1,536-step schedule
to a 24,576-step one. Every rate recorded for checkpoints 01, 02, 06 and
07 lies between 2.6e-5 and 3.5e-5; 03-05 recorded no peak rate.
The fresh-books rows of the wide set end about 0.01 worse than the parent
in every 1,536-step arm, whatever the rate; every other source improves.
At this peak the validation loss first rises well above the parent's
(3.76 at step 256 of the sweep) and comes back mostly as the rate decays.
The full run holds the rate near its peak for thousands of steps, so the
first improvement on the parent, and with it the first `model.pt`, may
come only in the second half. Until then the directory holds `last.pt`
and checkpoint 07 remains the best model. If the run must be stoppable
early with a gain in hand, 1.2e-4 recovers sooner and tied on the 64
validation rows.

### The run

```sh
DATA=$HOME/Custom_ML_Agent/data
OUT=checkpoints/general-next-token-08
PYTHONPATH=../training-mlx:. /opt/anaconda3/bin/python3 -u -m scripts.train_stream \
  --checkpoint checkpoints/general-next-token-07/model.pt --stream data/stream-08 \
  --lr 0.00025 --interval 512 --output "$OUT" 2>&1 | tee "$OUT.log"
```

The run covers all 24,576 steps (50,331,648 targets) with a 768-step
warmup and a cosine decay to 10% of the peak. It evaluates and saves
every 512 steps, 48 times; each evaluation and save took 25-40 s in the
sweep, 20-32 min in all. Training alone takes about 2.5 h at 5,100-5,700
tokens/s on a quiet machine and 4.5-6.7 h at 2,100-3,100 tokens/s under
today's load, so plan for 3-7 h in total. `status.json` in `$OUT` shows
progress.

If the run stops early, `$OUT/status.json` names `best_step` and
`$OUT/model.pt` holds those weights; if no step has beaten the parent yet,
use `last.pt` and the step under `last` instead. Restart into a new
directory, since an existing output is refused, and skip the steps
already trained. The restart begins with a fresh optimizer, its own
warmup and a cosine over the remaining steps, and exports only
improvements on its parent. A restart from `last.pt` measures its gains
against `last.pt`, which is worse than 07, so compare its best validation
loss with 07's 3.6145 before trusting it.

```sh
PYTHONPATH=../training-mlx:. /opt/anaconda3/bin/python3 -u -m scripts.train_stream \
  --checkpoint "$OUT/model.pt" --stream data/stream-08 --skip <best_step> \
  --lr 0.00025 --interval 512 --output checkpoints/general-next-token-08b
```

Score the selected weights against 07. The headline is the fixed
16,384-target test (`heldout`); report the 65,536-target test
(`distributed`) and the reserved books (`new_prose`) beside it.

```sh
/opt/anaconda3/bin/python3 -m scripts.score_language --data-root "$DATA" \
  --before checkpoints/general-next-token-07/model.pt --after "$OUT/model.pt" \
  --recall checkpoints/prefix-recall-01/recall.pt --extra-prose --output "$OUT/comparison.json"
/opt/anaconda3/bin/python3 -m scripts.probe_fluency --tokenizer "$DATA/tokenizers/wikitext_8k_byte_level" \
  --model "$OUT/model.pt" --output "$OUT/greedy-08.json"
/opt/anaconda3/bin/python3 -m scripts.probe_fluency --tokenizer "$DATA/tokenizers/wikitext_8k_byte_level" \
  --model "$OUT/model.pt" --search --output "$OUT/search-08.json"
```
