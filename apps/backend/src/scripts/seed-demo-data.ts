import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import mongoose from "mongoose";
import { UserModel } from "../database/mongo/models/user.model";
import { ProfileModel } from "../database/mongo/models/profile.model";
import { SchemeModel } from "../database/mongo/models/scheme.model";

const repositoryRoot = path.resolve(process.cwd(), "../..");
dotenv.config({ path: path.join(repositoryRoot, "apps/backend/.env") });

function readJson(filePath: string): any {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function stableObjectId(namespace: string, value: string): mongoose.Types.ObjectId {
  const hex = crypto.createHash("sha256").update(namespace + ":" + value).digest("hex").slice(0, 24);
  return new mongoose.Types.ObjectId(hex);
}

async function main(): Promise<void> {
  if (process.env.DEMO_SEED_CONFIRM !== "YES") {
    throw new Error("Safety stop: set DEMO_SEED_CONFIRM=YES to confirm seeding fictional demo records.");
  }

  const mongoUri = process.env.MONGODB_URI;
  if (!mongoUri) throw new Error("MONGODB_URI is missing. Configure apps/backend/.env.");

  const mongoUrl = new URL(mongoUri);
  const databaseName = decodeURIComponent(mongoUrl.pathname.replace(/^\//, "").split("/")[0] || "");
  if (!/(demo|test|sandbox)/i.test(databaseName) || /prod(uction)?/i.test(databaseName)) {
    throw new Error("Safety stop: MONGODB_URI must target a database whose name contains demo, test or sandbox and does not contain prod. Selected database: " + (databaseName || "(empty)"));
  }

  const fixtureDir = path.join(repositoryRoot, "evaluation/fixtures");
  const fixture = readJson(path.join(fixtureDir, "demo-evaluation-data.json"));
  const accountData = readJson(path.join(fixtureDir, "demo-accounts.json"));
  const catalog = readJson(path.join(repositoryRoot, "apps/backend/src/data/schemes.data.json"));

  const profilesById = new Map(fixture.profiles.map((profile: any) => [profile.id, profile]));
  if (accountData.accounts.length !== fixture.profiles.length) {
    throw new Error("Every synthetic profile must have exactly one demo account mapping.");
  }

  for (const account of accountData.accounts) {
    if (!profilesById.has(account.profileId)) throw new Error("Unknown profileId in demo accounts: " + account.profileId);
    if (!account.email.endsWith("@welfare-demo.test")) throw new Error("Demo account email must use the reserved .test domain: " + account.email);
  }

  await mongoose.connect(mongoUri);
  try {
    // Upsert, never delete. Stable IDs make this script safe to re-run.
    const schemeOps = catalog.map((scheme: any) => {
      const id = stableObjectId("welfare-demo-scheme", scheme.id);
      const { id: _catalogId, ...schemeFields } = scheme;
      return {
        updateOne: {
          filter: { _id: id },
          update: { $setOnInsert: { _id: id, ...schemeFields } },
          upsert: true,
        },
      };
    });

    await SchemeModel.bulkWrite(schemeOps as any, { ordered: true });

    let createdUsers = 0;
    let existingUsers = 0;
    let createdProfiles = 0;
    let updatedProfiles = 0;

    for (const account of accountData.accounts) {
      const profile = profilesById.get(account.profileId) as any;
      const userId = stableObjectId("welfare-demo-user", account.email);

      const existingByEmail = await UserModel.findOne({ email: account.email }).lean();
      if (existingByEmail && existingByEmail._id.toString() !== userId.toString()) {
        throw new Error("Safety stop: demo email already belongs to a different user record: " + account.email);
      }

      const existingById = await UserModel.findById(userId).lean();
      if (existingById && existingById.email !== account.email) {
        throw new Error("Safety stop: deterministic demo user ID is already occupied.");
      }

      const userResult = await UserModel.updateOne(
        { _id: userId },
        {
          $setOnInsert: {
            _id: userId,
            email: account.email,
            username: account.username,
            emailVerified: true,
            isActive: true,
            role: "citizen",
            providers: [{ type: "credentials", providerId: account.email }],
          },
        },
        { upsert: true },
      );

      if (userResult.upsertedCount > 0) createdUsers++;
      else existingUsers++;

      const profileFields = {
        userId,
        firstName: account.firstName,
        lastName: account.lastName,
        gender: profile.gender.toUpperCase(),
        dateOfBirth: new Date(account.dateOfBirth + "T00:00:00.000Z"),
        mobileNumber: account.mobileNumber,
        country: profile.location.country || "India",
        state: profile.location.state,
        district: profile.location.district,
        pincode: account.pincode,
        areaType: profile.location.areaType.toUpperCase(),
        annualIncome: profile.annualIncome,
        bplStatus: account.bplStatus,
        casteCategory: profile.casteCategory,
        religion: profile.religion,
        occupationType: profile.occupationType,
        employmentStatus: profile.employmentStatus,
        profileCompletionPercentage: 51,
      };

      const profileResult = await ProfileModel.updateOne(
        { userId },
        { $set: profileFields, $setOnInsert: { userId } },
        { upsert: true, runValidators: true },
      );

      if (profileResult.upsertedCount > 0) createdProfiles++;
      else updatedProfiles++;
    }

    await Promise.all([
      SchemeModel.createIndexes(),
      UserModel.createIndexes(),
      ProfileModel.createIndexes(),
    ]);

    console.log(JSON.stringify({
      success: true,
      database: databaseName,
      schemesUpserted: catalog.length,
      demoAccountsCreated: createdUsers,
      demoAccountsAlreadyPresent: existingUsers,
      profilesCreated: createdProfiles,
      profilesRefreshed: updatedProfiles,
      demoLoginEmails: accountData.accounts.map((account: any) => account.email),
      warning: "Only use this email-only demo login on a local/demo deployment. These are synthetic demonstration identities, not secure production accounts.",
    }, null, 2));
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error("Demo seed failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
