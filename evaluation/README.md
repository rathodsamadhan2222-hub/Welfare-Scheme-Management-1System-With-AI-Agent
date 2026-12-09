# Demo evaluation data

This folder contains synthetic test profiles and query cases for the Welfare Scheme Management System.

## Files

- `fixtures/demo-evaluation-data.json`: 7 fictional profiles and 12 query cases, with initial relevance labels that refer to IDs in `apps/backend/src/data/schemes.data.json`.
- `results.template.json`: a blank recording sheet for the three comparison methods.
- `score-results.mjs`: calculates macro-average Precision@5 and Recall@5, average complete-response time, average time-to-first-token, and optional manual correctness ratings from recorded outputs.

## Safety and academic use

The profiles are fictional. No real citizen details are included. The expected relevance labels are starter labels based on the repository's own sample catalogue; a knowledgeable reviewer must verify them before formal evaluation. These fixtures do not contain measured results, and they must not be described as experimental findings.

Use a local development database only. Do not load test fixtures into a production database. Do not run the existing scheme seeder against production: it deletes the current scheme collection before inserting its sample records.

## Recording real outputs

1. Start the application against a disposable development database populated with the sample scheme catalogue.
2. Copy `results.template.json` to `results.json`.
3. For every case ID, use the associated profile and query in `fixtures/demo-evaluation-data.json`.
4. Run each method against the same case: keyword search, rule-based filtering, and the proposed recommendation system.
5. Record the returned scheme IDs in their actual returned order. Keep at most the first five IDs.
6. Record `totalResponseTimeMs` from API request receipt until the complete response is received. Record `timeToFirstTokenMs` separately when streaming is used. Enter a manual correctness score from 1 to 5 only after a reviewer applies the report's rating rubric.
7. Calculate the metrics:

   - Precision@5 = relevant IDs among the top five / 5
   - Recall@5 = relevant IDs among the top five / all expected relevant IDs

   The script computes the mean of the per-query values (macro average). Response-time averages use entries for which a numeric time was recorded.

For a fair comparison, use the same scheme catalogue, question set, profile data and relevance labels across all methods. Rule-based filtering alone does not rank results; define and document a deterministic ordering for its result list before selecting its top five. Do not silently invent an ordering after seeing the scores.

## Run the scorer

From the repository root, after filling in `evaluation/results.json`:

```bash
node evaluation/score-results.mjs evaluation/results.json
```

The script validates returned IDs against the seed catalogue and prints JSON results. It does not call the AI provider or run the application; it scores outputs that you have actually recorded.
