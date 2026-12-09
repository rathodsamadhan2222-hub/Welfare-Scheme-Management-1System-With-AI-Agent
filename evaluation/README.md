# Demo evaluation data

This folder contains synthetic test profiles, query cases and an optional local benchmark runner.

## Files

- `fixtures/demo-evaluation-data.json`: 7 fictional profiles and 12 query cases, with starter relevance labels linked to IDs in `apps/backend/src/data/schemes.data.json`.
- `results.template.json`: blank manual recording sheet for keyword search, rule-based filtering and the proposed system.
- `score-results.mjs`: calculates macro-average Precision@5, Recall@5, average time and optional manual correctness from recorded outputs.
- `run-local-benchmark.ts`: invokes the repository's actual keyword-search, rule-filtering and recommendation service functions against a disposable MongoDB database, with three repetitions by default.

## Safety and academic use

All profiles are fictional. The relevance labels are starter labels based on the repository's sample catalogue and must be checked by a knowledgeable reviewer before academic reporting. They are not actual research ground truth and do not contain measured system results.

The runner writes only to a MongoDB database whose name contains `test`, `sandbox` or `demo`, and requires `DEMO_BENCHMARK_ALLOW_DB_WRITE=true`. It refuses to proceed if the selected scheme collection contains unrelated scheme documents. It upserts only the 50 sample schemes and does not create User or Profile records; profile objects are passed directly to the service methods. Never point this script at production.

## Run the local benchmark

1. Start or configure a disposable MongoDB database, for example `mongodb://127.0.0.1:27017/welfare_demo_test`.
2. Put its URI in `MONGODB_URI` in `apps/backend/.env`, or export it in your shell.
3. From the repository root, run:

   ```bash
   DEMO_BENCHMARK_ALLOW_DB_WRITE=true npx tsx evaluation/run-local-benchmark.ts
   ```

4. By default the runner disables the OpenRouter key for this process. This makes search metadata extraction use the repository's deterministic keyword fallback and makes AI recommendation scoring use its zero-score fallback; it avoids external API calls and charges. The resulting Proposed System run therefore measures the rule-filter plus fallback path, not live LLM scoring.
5. To exercise the OpenRouter calls as implemented by the project, configure `OPENROUTER_API_KEY` and explicitly run:

   ```bash
   DEMO_BENCHMARK_ALLOW_DB_WRITE=true npx tsx evaluation/run-local-benchmark.ts --use-openrouter
   ```

   This sends external API requests and may incur provider usage/costs. Each of 12 questions is repeated three times by default.
6. Results are written to `evaluation/results.generated.json`. This file contains actual returned IDs and measured local service-pipeline durations. The duration excludes browser/network latency and is not equivalent to full end-to-end streamed chat response time.

## Metrics

For each question:

- Precision@5 = relevant returned scheme IDs in the first five / 5.
- Recall@5 = relevant returned scheme IDs in the first five / all expected relevant scheme IDs.

The scorer computes the macro-average over all recorded question/repetition pairs. It also reports mean measured processing duration in seconds. A manual 1–5 correctness rating is intentionally left blank because a human reviewer must score generated answers using the rating rubric in the report.

For a fair comparison, use the same catalogue, questions, profiles and reviewer-approved labels for all methods. Rule-based filtering has no ranking stage. The runner uses a deterministic alphabetic input order before filtering, making its top five reproducible; state this ordering in the evaluation protocol.

## Score a result file

```bash
node evaluation/score-results.mjs evaluation/results.generated.json
```

The scorer does not run the application or call an AI provider. It only evaluates the IDs and timings recorded by the benchmark runner or supplied manually.
