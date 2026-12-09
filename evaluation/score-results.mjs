#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const fixturePath = path.join(here, "fixtures", "demo-evaluation-data.json");
const catalogPath = path.join(root, "apps", "backend", "src", "data", "schemes.data.json");
const resultsPath = path.resolve(process.cwd(), process.argv[2] || path.join(here, "results.json"));

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (error) {
    throw new Error(`Could not read valid JSON from ${filePath}: ${error.message}`);
  }
}

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

const fixture = readJson(fixturePath);
const catalog = readJson(catalogPath);
const results = readJson(resultsPath);
const knownIds = new Map(catalog.map((scheme) => [scheme.id, scheme]));
const casesById = new Map(fixture.cases.map((testCase) => [testCase.id, testCase]));
const methodNames = ["keyword_search", "rule_based_filtering", "proposed_system"];

const output = {
  dataset: fixture.datasetName,
  testCases: fixture.cases.length,
  note: "Metrics are calculated only from recorded outputs in the supplied results file.",
  methods: {},
};

for (const methodName of methodNames) {
  const rows = results.methods?.[methodName];
  if (!Array.isArray(rows)) {
    output.methods[methodName] = { error: "Missing method result array." };
    continue;
  }

  const seenCases = new Set();
  const precisionValues = [];
  const recallValues = [];
  const totalTimes = [];
  const firstTokenTimes = [];
  const correctnessValues = [];
  const invalidIds = [];
  let scoredRuns = 0;
  const scoredCaseIds = new Set();

  for (const row of rows) {
    const testCase = casesById.get(row.caseId);
    if (!testCase) {
      throw new Error(`Unknown case ID "${row.caseId}" in ${methodName}.`);
    }
    if (seenCases.has(row.caseId)) {
      throw new Error(`Duplicate case ID "${row.caseId}" in ${methodName}.`);
    }
    seenCases.add(row.caseId);

    const repeats = Array.isArray(row.runs) ? row.runs : [row];
    for (const run of repeats) {
      if (!Array.isArray(run.retrievedSchemeIds)) continue;

      const returned = run.retrievedSchemeIds.slice(0, 5);
      for (const id of returned) {
        if (!knownIds.has(id)) invalidIds.push(id);
      }

      const returnedSet = new Set(returned);
      const expectedSet = new Set(testCase.expectedRelevantSchemeIds);
      const hits = [...returnedSet].filter((id) => expectedSet.has(id)).length;

      precisionValues.push(hits / 5);
      recallValues.push(expectedSet.size ? hits / expectedSet.size : 0);
      scoredRuns += 1;
      scoredCaseIds.add(row.caseId);

      if (Number.isFinite(run.totalResponseTimeMs) && run.totalResponseTimeMs >= 0) {
        totalTimes.push(run.totalResponseTimeMs);
      }
      if (Number.isFinite(run.timeToFirstTokenMs) && run.timeToFirstTokenMs >= 0) {
        firstTokenTimes.push(run.timeToFirstTokenMs);
      }
      if (Number.isFinite(run.manualCorrectness) && run.manualCorrectness >= 1 && run.manualCorrectness <= 5) {
        correctnessValues.push(run.manualCorrectness);
      }
    }
  }

  output.methods[methodName] = {
    scoredCases: scoredCaseIds.size,
    scoredRuns,
    totalCases: fixture.cases.length,
    coveragePercent: Number((scoredCaseIds.size / fixture.cases.length * 100).toFixed(2)),
    precisionAt5: mean(precisionValues) === null ? null : Number(mean(precisionValues).toFixed(4)),
    recallAt5: mean(recallValues) === null ? null : Number(mean(recallValues).toFixed(4)),
    averageMeasuredDurationSeconds: mean(totalTimes) === null ? null : Number((mean(totalTimes) / 1000).toFixed(3)),
    averageTimeToFirstTokenSeconds: mean(firstTokenTimes) === null ? null : Number((mean(firstTokenTimes) / 1000).toFixed(3)),
    averageManualCorrectness: mean(correctnessValues) === null ? null : Number(mean(correctnessValues).toFixed(2)),
    invalidSchemeIds: [...new Set(invalidIds)],
  };
}

console.log(JSON.stringify(output, null, 2));
