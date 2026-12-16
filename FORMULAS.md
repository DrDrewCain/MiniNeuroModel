# MiniMac formula decoder

This local experiment maps short English prompts to two-input arithmetic
functions. It uses the embeddings and final contextual states of the
MiniMac 07 language model. A separate 398,682-parameter recurrent decoder
generates every token of the answer from a learned distribution over the
36 vocabulary entries found in training answers. No function skeleton or
reference output is supplied at inference time.

The decoder targets sums, differences in either order, products, minima,
maxima, absolute differences and sums of squares. It also learned one
optional addition, subtraction or multiplication by a constant from 2 to 9.
Use integer inputs. Requests outside this family can produce plausible but
incorrect suggestions.

## Run locally

Extract the formula add-on and MiniMac Edge 07 into the same parent
directory. Use the original Python environment inside `minimac-edge`.
This extension does not require adapter 08.

```sh
python -m scripts.formula --prompt "Write a Python function that returns the sum of two numbers."
python -m scripts.formula --prompt "Write a Python function that returns the sum of two numbers." \
  --example 4 -6 -2 --example -8 5 -3 --example 3 9 12
python -m scripts.score_formula --verify checkpoints/formula-09b/performance.json --replay
python -m scripts.score_formula --decoder checkpoints/formula-09 \
  --verify checkpoints/formula-09/extended.json --replay
```

The command prints a JSON suggestion. A prompt alone has status
`unverified`. Supplying observations searches up to eight alternatives for
the first one consistent with every example. Matching a few examples does
not prove the solution is correct. Conflicting readings or no matching
candidate produce no suggestion. Duplicate readings add no weight.
Examples affect only this request and are never written to a checkpoint.
Do not enter sensitive data.

The checker accepts a single function with two arguments and one arithmetic
return expression. It parses the syntax tree and combines integer values
using a small list of supported operations. It never executes generated
Python or communicates with hardware. Source size, depth, integer ranges
and operation count are bounded. The program cannot authorize a motion
or command. Always review output before use.

## Evaluation

Both training runs used the same 128 formulas. Each held out 24 different
formulas for validation and 48 for testing. Training and validation
programs have disjoint output signatures on a 49-pair integer grid.
A candidate must match all 49 answers to count as correct. This finite
check can miss mistakes on other inputs. Rejected or incomplete functions
count as failures. In examples mode, the three extra labeled points
`(4, -6)`, `(-8, 5)` and `(3, 9)` are separate from all scoring points.

The first run used 1,824 generated prompts. Its errors on the 192
composition prompts and 24 handwritten prompts informed the second
training set of 3,904 prompts. Those two tests are regression checks.
The 32 sensor questions were written after the expanded data was fixed.
They use new phrasing of familiar operations. The readings are synthetic.
No real robot or microphone was used.

| Prompt set | First model | Expanded model | First model with examples | Expanded model with examples |
|---|---:|---:|---:|---:|
| Compositions | 169/192 | 192/192 | 183/192 | 192/192 |
| Handwritten arithmetic | 11/24 | 18/24 | 16/24 | 21/24 |
| New sensor wording | 16/32 | 21/32 | 22/32 | 29/32 |

Both models had the same counts for greedy decoding and for eight-way
search with syntax checks alone. With the three examples, both declined
all remaining cases. Adapter 08 produced no complete accepted functions
on this benchmark. These are narrow formula tests. The decoder does not
change general next-token accuracy.

For example, the expanded decoder interpreted a request for the change
from x to y as x minus y. The readings led it to select y minus x.
It could not find a matching candidate for "Triple the product of the
two inputs." No examples were used in training from these new prompts.

The archived reports include model and tokenizer hashes, learning curves,
test prompts, generated text, candidate costs, observations, selection
outcomes and recomputable counts. `--verify` checks these outcomes.
`--replay` also regenerates the formula decoder outputs and checks their
costs. The earlier 08 completions are saved in each report. Regenerating
those requires the 08 adapter and the source checkout.

## Repeat training from source

Point `TOK` to the local 8k byte-level tokenizer. Use new output paths.
Omit `--expanded` from the first command to train the original variant.
The temporary feature file holds hundreds of megabytes of local tensors.
Keep it outside version control.

```sh
MODEL=checkpoints/general-next-token-07/model.pt
python -m scripts.formula_features --model "$MODEL" --tokenizer "$TOK" \
  --cache data/formula-features.pt --expanded
python -m scripts.train_formula --cache data/formula-features.pt --output checkpoints/formula-replay
python -m scripts.formula_baseline --model "$MODEL" --tokenizer "$TOK" \
  --adapter checkpoints/code-08 --output data/formula-baseline.json
python -m scripts.score_formula --model "$MODEL" --tokenizer "$TOK" \
  --decoder checkpoints/formula-replay --baseline data/formula-baseline.json \
  --include-sensors --output checkpoints/formula-replay/performance.json
```
