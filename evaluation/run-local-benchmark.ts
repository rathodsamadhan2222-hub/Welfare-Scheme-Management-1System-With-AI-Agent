import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import mongoose from "mongoose";
import { performance } from "node:perf_hooks";

const root = process.cwd();
dotenv.config({ path: path.join(root, "apps/backend/.env") });

import { SchemeModel } from "../apps/backend/src/database/mongo/models/scheme.model";
import { schemeRepository } from "../apps/backend/src/database/repository/scheme.repository";
import { searchSchemes } from "../apps/backend/src/modules/ai/tools/functions/search-schemes";
import { recommendSchemesService } from "../apps/backend/src/modules/citizenDashboardData/recommend-schemes.service";
import { ruleBasedFilterationService } from "../apps/backend/src/modules/citizenDashboardData/rule-based-filteration.service";
import type { ProfileServiceResponseType } from "../apps/backend/src/modules/citizenDashboardData/profile.service";
import { UserId } from "../apps/backend/src/entity/user/userId";

const fixturePath = path.join(root, "evaluation/fixtures/demo-evaluation-data.json");
const cataloguePath = path.join(root, "apps/backend/src/data/schemes.data.json");
const outputPath = path.resolve(root, process.env.BENCHMARK_OUTPUT || "evaluation/results.generated.json");
const repeats = Number(process.env.BENCHMARK_REPEATS || 3);
const useOpenRouter = process.argv.includes("--use-openrouter");

function readJson(filePath: string): any {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function stableObjectId(seed: string): mongoose.Types.ObjectId {
  const hex = crypto.createHash("sha256").update(seed).digest("hex").slice(0, 24);
  return new mongoose.Types.ObjectId(hex);
}

function average(values: number[]): number | null {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function scoreRuns(rows: any[], cases: any[]) {
  const caseMap = new Map(cases.map((item) => [item.id, item]));
  const precision: number[] = [];
  const recall: number[] = [];
  const times: number[] = [];
  let scoredRuns = 0;

  for (const row of rows) {
    const testCase = caseMap.get(row.caseId);
    if (!testCase || !Array.isArray(row.runs)) continue;

    for (const run of row.runs) {
      if (!Array.isArray(run.retrievedSchemeIds)) continue;
      const expected = new Set(testCase.expectedRelevantSchemeIds);
      const returned = new Set(run.retrievedSchemeIds.slice(0, 5));
      const hits = [...returned].filter((id) => expected.has(id)).length;
      precision.push(hits / 5);
      recall.push(expected.size ? hits / expected.size : 0);
      if (Number.isFinite(run.totalResponseTimeMs)) times.push(run.totalResponseTimeMs);
      scoredRuns += 1;
    }
  }

  return {
    scoredRuns,
    precisionAt5: average(precision),
    recallAt5: average(recall),
    averagePipelineTimeSeconds: average(times) === null ? null : (average(times) as number) / 1000,
  };
}

async function main() {
  if (process.env.DEMO_BENCHMARK_ALLOW_DB_WRITE !== "true") {
    throw new Error("Set DEMO_BENCHMARK_ALLOW_DB_WRITE=true to confirm that this script may write sample schemes to a disposable test database.");
  }

  const mongoUri = process.env.MONGODB_URI;
  if (!mongoUri) throw new Error("MONGODB_URI is missing. Add it to apps/backend/.env or the environment.");

  const mongoUrl = new URL(mongoUri);
  const databaseName = decodeURIComponent(mongoUrl.pathname.replace(/^\\//, "").split("/")[0] || "");
  if (!/(test|sandbox|demo)/i.test(databaseName)) {
    throw new Error("Safety stop: database name must contain 'test', 'sandbox', or 'demo'. Current database name: " + (databaseName || "(empty)"));
  }

  if (useOpenRouter && !process.env.OPENROUTER_API_KEY) {
    throw new Error("--use-openrouter was specified, but OPENROUTER_API_KEY is not configured.");
  }
  if (!useOpenRouter) {
    // Default to deterministic fallback behavior and avoid external LLM calls or API charges.
    delete process.env.OPENROUTER_API_KEY;
  }

  const fixture = readJson(fixturePath);
  const catalogue = readJson(cataloguePath);
  const knownCatalogIds = new Set(catalogue.map((scheme: any) => scheme.id));

  if (new Set(catalogue.map((scheme: any) => scheme.id)).size !== catalogue.length) {
    throw new Error("The sample scheme catalogue contains duplicate IDs. Fix those before benchmarking.");
  }

  for (const testCase of fixture.cases) {
    for (const expectedId of testCase.expectedRelevantSchemeIds) {
      if (!knownCatalogIds.has(expectedId)) {
        throw new Error("Unknown relevance label " + expectedId + " in case " + testCase.id);
      }
    }
  }

  await mongoose.connect(mongoUri);
  try {
    const idByDemoCode = new Map<string, mongoose.Types.ObjectId>();
    const demoCodeByObjectId = new Map<string, string>();
    const operations = catalogue.map((scheme: any) => {
      const objectId = stableObjectId("welfare-demo-benchmark:" + scheme.id);
      idByDemoCode.set(scheme.id, objectId);
      demoCodeByObjectId.set(objectId.toString(), scheme.id);

      const document = {
        title: scheme.title,
        description: scheme.description,
        ministry: scheme.ministry,
        category: scheme.category,
        tags: scheme.tags || [],
        eligibility: scheme.eligibility,
        benefits: scheme.benefits || [],
        documentsRequired: scheme.documentsRequired || [],
        applicationUrl: scheme.applicationUrl,
        trackingMeta: scheme.trackingMeta,
        status: scheme.status,
      };

      return {
        updateOne: {
          filter: { _id: objectId },
          update: { $setOnInsert: { _id: objectId, ...document } },
          upsert: true,
        },
      };
    });

    // Refuse to touch unrelated scheme documents in this database.
    const existing = await SchemeModel.find({}, { _id: 1 }).lean();
    const expectedMongoIds = new Set([...demoCodeByObjectId.keys()]);
    const unexpected = existing.filter((doc: any) => !expectedMongoIds.has(doc._id.toString()));
    if (unexpected.length) {
      throw new Error("Safety stop: the selected test database already contains " + unexpected.length + " unrelated scheme records. Choose a fresh database.");
    }

    await SchemeModel.bulkWrite(operations as any, { ordered: true });
    await SchemeModel.createIndexes();

    const allSchemes = (await schemeRepository.findAllSchemesWithoutLimit()).sort((a: any, b: any) =>
      a.getTitle().localeCompare(b.getTitle()) || a.id.toString().localeCompare(b.id.toString())
    );

    if (allSchemes.length !== catalogue.length) {
      throw new Error("Expected " + catalogue.length + " sample schemes but found " + allSchemes.length + ".");
    }

    const syntheticUserId = new UserId("000000000000000000000001");
    const methods: Record<string, any[]> = {
      keyword_search: [],
      rule_based_filtering: [],
      proposed_system: [],
    };

    for (const testCase of fixture.cases) {
      const profile = fixture.profiles.find((item: any) => item.id === testCase.profileId);
      if (!profile) throw new Error("Missing profile " + testCase.profileId);

      const serviceProfile: ProfileServiceResponseType = {
        age: profile.age,
        gender: profile.gender,
        annualIncome: profile.annualIncome,
        location: profile.location,
        employmentStatus: profile.employmentStatus,
        occupationType: profile.occupationType,
        casteCategory: profile.casteCategory,
        religion: profile.religion,
      };

      const keywordRow: any = { caseId: testCase.id, runs: [] };
      const rulesRow: any = { caseId: testCase.id, runs: [] };
      const proposedRow: any = { caseId: testCase.id, runs: [] };

      for (let repetition = 1; repetition <= repeats; repetition += 1) {
        let started = performance.now();
        const keywordResults = await searchSchemes(testCase.query);
        const keywordMs = performance.now() - started;
        keywordRow.runs.push({
          repetition,
          retrievedSchemeIds: keywordResults
            .map((item: any) => demoCodeByObjectId.get(String(item.id)))
            .filter(Boolean)
            .slice(0, 5),
          totalResponseTimeMs: Number(keywordMs.toFixed(2)),
          timeToFirstTokenMs: null,
          manualCorrectness: null,
        });

        started = performance.now();
        const ruleResults = await ruleBasedFilterationService(serviceProfile, allSchemes);
        const ruleMs = performance.now() - started;
        rulesRow.runs.push({
          repetition,
          retrievedSchemeIds: ruleResults
            .map((item: any) => demoCodeByObjectId.get(item.id.toString()))
            .filter(Boolean)
            .slice(0, 5),
          totalResponseTimeMs: Number(ruleMs.toFixed(2)),
          timeToFirstTokenMs: null,
          manualCorrectness: null,
        });

        started = performance.now();
        const proposedResult = await recommendSchemesService.getRecommendations(
          serviceProfile,
          syntheticUserId,
          allSchemes,
        );
        const proposedMs = performance.now() - started;
        proposedRow.runs.push({
          repetition,
          retrievedSchemeIds: proposedResult.recommendations
            .map((item: any) => demoCodeByObjectId.get(String(item.id)))
            .filter(Boolean)
            .slice(0, 5),
          totalResponseTimeMs: Number(proposedMs.toFixed(2)),
          timeToFirstTokenMs: null,
          manualCorrectness: null,
        });
      }

      methods.keyword_search.push(keywordRow);
      methods.rule_based_filtering.push(rulesRow);
      methods.proposed_system.push(proposedRow);
      console.log("Completed " + testCase.id + " (" + testCase.query + ")");
    }

    const result = {
      metadata: {
        datasetName: fixture.datasetName,
        databaseName,
        createdAt: new Date().toISOString(),
        profileCount: fixture.profiles.length,
        questionCount: fixture.cases.length,
        repetitionsPerQuestion: repeats,
        totalSchemeCount: allSchemes.length,
        llmMode: useOpenRouter ? "OpenRouter enabled; API usage may incur cost" : "Deterministic fallback mode; no OpenRouter calls",
        timingDefinition: "Local service-pipeline execution time. This excludes browser/network latency and, for non-streaming function calls, is not the same as end-to-end chat response time.",
        relevanceLabels: "Starter labels from demo fixture; review them before academic reporting.",
        notes: "Synthetic benchmark only. Profiles are held in memory and no User or Profile documents are created. Only sample Scheme documents are upserted into the explicitly named disposable test database.",
      },
      methods,
    };

    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, JSON.stringify(result, null, 2) + "\n", "utf8");

    const summary = {
      outputPath,
      metadata: result.metadata,
      metrics: {
        keyword_search: scoreRuns(methods.keyword_search, fixture.cases),
        rule_based_filtering: scoreRuns(methods.rule_based_filtering, fixture.cases),
        proposed_system: scoreRuns(methods.proposed_system, fixture.cases),
      },
    };

    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error("Benchmark stopped:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
