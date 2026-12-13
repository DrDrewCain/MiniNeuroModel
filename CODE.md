# Programming completion adapter 08

This optional adapter adds a learned correction to the output of the
original 07 language checkpoint. It runs on a CPU. It has no link to the
robot controller. The base checkpoint, online learner and token embeddings
stay unchanged. Treat every suggestion as untrusted text.

## Use with MiniMac Edge 07

Extract the original 07 kit and this add-on into the same parent directory.
The add-on supplies a new `checkpoints/code-08` directory and additional
Python files under `minimac-edge/scripts`. It requires the original kit's
Python environment. From inside `minimac-edge`, run

```sh
python -m scripts.verify_code checkpoints/code-08
python -m scripts.code_adapter \
  --model checkpoints/general-next-token-07/model.pt \
  --tokenizer data/tokenizer --adapter checkpoints/code-08 \
  --instruction "Write a Python function that returns the sum of two numbers." \
  --prefix 'def add(a, b)' --tokens 8
```

`--prefix` accepts existing code and `--input` an optional example input.
The command prints a JSON suggestion and never executes it. Run it only
with trusted local weight files. The hashes detect mismatched files.

## Benchmark correction

Disregard the Stack Overflow and combined external scores in the original
07 kit. The crawl contains 260,859 Unicode replacement characters in
601,740 characters plus 2,911 NUL bytes. This captured binary content
cannot establish a coding regression. The separate general language and
Gutenberg samples still pass the text checks. New source-checkout runs
exclude the damaged capture and reject control bytes in text samples.

## What changed

The rank-64 adapter has 577,344 learned parameters. Training used the final
hidden states from checkpoint 07 on 1,792 local programming examples.
Each of six passes saw 181,239 answer tokens. The sixth pass had the
lowest cross-entropy on 96 separate validation examples, falling from
5.418 to 2.141. Neither prompts nor right padding contributed to loss.

The test contains 192 other local programming tasks. We kept up to 80
preceding prompt tokens and scored up to 128 reference answer tokens with
the true preceding tokens supplied. We excluded duplicate normalized
questions and answers and overlapping 32-token answer spans across
selected records. Coverage of these examples in the original pretraining
data is unknown. The local answers have not been checked for correctness.

| Metric | 05 | 07 | 07 with adapter |
|---|---:|---:|---:|
| Next token over 20,151 answer positions | 24.41% | 28.72% | 57.77% |
| Excluding whitespace-only tokens, 14,997 positions | 23.12% | 25.62% | 48.51% |
| Answer perplexity | 308.29 | 205.79 | 8.58 |
| Mean matching prefix of eight generated tokens | 0 | 0 | 1.21 |
| All eight generated tokens exactly match | 0/24 | 0/24 | 0/24 |

The paired 95% bootstrap interval for the adapter's accuracy gain over 07
was 27.62 to 30.51 percentage points across 4,000 task resamples. The
last two rows use the first 24 test tasks and greedy generation without
reference feedback. Different valid formulations can score zero. The
adapter also failed a manual two-number addition prompt, producing an
unrelated function name and repeated spaces. An existing return statement
prefix did not fix the result. No programs were executed, and these results
give no estimate of functional correctness or general-language improvement.

## Reproduce from the source checkout

Point `DATA` at the existing local data directory. The training and scoring
commands require new output paths. No external model or network is needed.

```sh
BASE=checkpoints/general-next-token-07/model.pt
TOK="$DATA/tokenizers/wikitext_8k_byte_level"
TASKS="$DATA/training/code/code-instructions.txt"
OUT=checkpoints/code-replay
python -m scripts.train_code_adapter --model "$BASE" --tokenizer "$TOK" \
  --data "$TASKS" --output "$OUT"
python -m scripts.score_code --model "$BASE" --tokenizer "$TOK" --data "$TASKS" \
  --baseline checkpoints/general-next-token-05/model.pt --adapter "$OUT" \
  --output "$OUT/performance.json"
python -m scripts.verify_code "$OUT"
```

The JSON record contains hashes, split identifiers, validation history,
per-task measurements and aggregate results. The verifier checks the head
hash and task separation, then recomputes the summary and paired interval.
The training data and checkpoint 05 are only needed for full reproduction.
