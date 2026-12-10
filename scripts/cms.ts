#!/usr/bin/env tsx
/**
 * OpenPost CMS CLI — doctor & bootstrap
 *
 * Usage:
 *   npm run cms:doctor
 *   npm run cms:bootstrap -- --email admin@example.com --password secret123 --name "Admin"
 *
 * Or via environment variables:
 *   BOOTSTRAP_ADMIN_EMAIL
 *   BOOTSTRAP_ADMIN_PASSWORD
 *   BOOTSTRAP_ADMIN_NAME
 */

// ------------------------------------------------------
// 1. LOAD ENVIRONMENT VARIABLES FIRST
// ------------------------------------------------------

import dotenv from "dotenv";

// Load .env.local (used by Next.js)
dotenv.config({ path: ".env.local" });

// Also load .env as a fallback.
// Existing variables from .env.local are not overwritten.
dotenv.config({ path: ".env" });

// ------------------------------------------------------
// 2. IMPORT PACKAGES
// ------------------------------------------------------

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import crypto from "crypto";

// ------------------------------------------------------
// 3. DATABASE CONFIGURATION
// ------------------------------------------------------

const databaseUrl = process.env.DATABASE_URL?.trim();

const prisma = new PrismaClient({
  adapter: new PrismaPg({
    connectionString: databaseUrl || "",
  }),
});

// ------------------------------------------------------
// 4. TYPES AND HELPER FUNCTIONS
// ------------------------------------------------------

type CheckResult = {
  name: string;
  ok: boolean;
  msg: string;
};

function envCheck(name: string, required = true): CheckResult {
  const value = process.env[name]?.trim();

  const isPlaceholder =
    !value ||
    value.toLowerCase().includes("your-") ||
    value.toLowerCase().includes("placeholder") ||
    value.toLowerCase().includes("replace-me");

  const valid = !isPlaceholder && value.length >= 4;

  return {
    name,
    ok: valid || !required,
    msg: valid
      ? "FOUND"
      : required
        ? "MISSING or placeholder"
        : "optional / not set",
  };
}

/**
 * Checks whether DATABASE_URL is present and has a password.
 * Does not print the actual URL or password.
 */
function validateDatabaseUrl(): {
  ok: boolean;
  message: string;
} {
  const value = process.env.DATABASE_URL?.trim();

  if (!value) {
    return {
      ok: false,
      message: "DATABASE_URL is missing from .env.local",
    };
  }

  try {
    const parsed = new URL(value);

    if (
      parsed.protocol !== "postgresql:" &&
      parsed.protocol !== "postgres:"
    ) {
      return {
        ok: false,
        message: "DATABASE_URL must start with postgres:// or postgresql://",
      };
    }

    if (!parsed.username) {
      return {
        ok: false,
        message: "Database username is missing from DATABASE_URL",
      };
    }

    if (!parsed.password) {
      return {
        ok: false,
        message: "Database password is missing from DATABASE_URL",
      };
    }

    return {
      ok: true,
      message: "DATABASE_URL format looks valid",
    };
  } catch {
    return {
      ok: false,
      message: "DATABASE_URL is not a valid connection URL",
    };
  }
}

function getArg(name: string): string | null {
  const index = process.argv.indexOf(name);

  if (index !== -1 && process.argv[index + 1]) {
    return process.argv[index + 1];
  }

  // Also supports: --email=admin@example.com
  const prefixedArg = process.argv.find((arg) =>
    arg.startsWith(name + "="),
  );

  if (prefixedArg) {
    return prefixedArg.substring(name.length + 1);
  }

  return null;
}

// ------------------------------------------------------
// 5. DOCTOR COMMAND
// ------------------------------------------------------

async function runDoctor() {
  console.log("\n=== OpenPost CMS Doctor ===\n");

  const checks: CheckResult[] = [];

  // Node version
  const nodeVersion = process.versions.node;
  const nodeOk = parseInt(nodeVersion.split(".")[0], 10) >= 18;

  checks.push({
    name: "Node >=18",
    ok: nodeOk,
    msg: nodeVersion,
  });

  // Required environment variables
  checks.push(envCheck("DATABASE_URL", true));
  checks.push(envCheck("NEXT_PUBLIC_SUPABASE_URL", true));
  checks.push(envCheck("NEXT_PUBLIC_SUPABASE_ANON_KEY", true));
  checks.push(envCheck("SUPABASE_SERVICE_ROLE_KEY", true));

  // Optional environment variables
  checks.push(envCheck("R2_ACCOUNT_ID", false));
  checks.push(envCheck("R2_ACCESS_KEY_ID", false));
  checks.push(envCheck("R2_SECRET_ACCESS_KEY", false));
  checks.push(envCheck("R2_BUCKET_NAME", false));
  checks.push(envCheck("CRON_SECRET", false));
  checks.push(envCheck("NEXT_PUBLIC_APP_URL", false));

  // Print environment checks
  for (const check of checks) {
    console.log(
      `${check.ok ? "✓" : "✗"} ${check.name}: ${check.msg}`,
    );
  }

  // Check database URL format
  const dbValidation = validateDatabaseUrl();

  console.log(
    `${dbValidation.ok ? "✓" : "✗"} Database URL: ${dbValidation.message}`,
  );

  // ----------------------------------------------------
  // DATABASE CONNECTION
  // ----------------------------------------------------

  if (dbValidation.ok) {
    try {
      await prisma.$connect();

      console.log("✓ Database connection: OK");

      // Check database tables
      const tables = await prisma.$queryRaw<
        Array<{ table_name: string }>
      >`
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = 'public'
      `;

      const tableNames = tables.map((table) => table.table_name);

      const requiredTables = [
        "profiles",
        "projects",
        "project_members",
        "blogs",
        "authors",
        "media",
        "audit_logs",
        "invites",
      ];

      for (const table of requiredTables) {
        const exists = tableNames.includes(table);

        console.log(
          `${exists ? "✓" : "✗"} Table ${table}: ${
            exists
              ? "exists"
              : "MISSING — run npx prisma migrate deploy"
          }`,
        );
      }

      // Check user_role enum
      try {
        const enumValues = await prisma.$queryRaw<
          Array<{ enumlabel: string }>
        >`
          SELECT enumlabel
          FROM pg_enum
          JOIN pg_type
            ON pg_enum.enumtypid = pg_type.oid
          WHERE pg_type.typname = 'user_role'
          ORDER BY enumsortorder
        `;

        const labels = enumValues.map((item) => item.enumlabel);

        console.log(
          `  user_role enum values: ${labels.join(", ")}`,
        );

        const requiredRoles = [
          "OWNER",
          "ADMIN",
          "EDITOR",
          "AUTHOR",
          "CONTRIBUTOR",
        ];

        const hasAllRoles = requiredRoles.every((role) =>
          labels.includes(role),
        );

        console.log(
          `${hasAllRoles ? "✓" : "✗"} Canonical 5 roles: ${
            hasAllRoles
              ? "OK"
              : "MISSING — check migration 019"
          }`,
        );
      } catch (error: any) {
        console.log(
          `✗ Enum check failed: ${error.message}`,
        );
      }
    } catch (error: any) {
      console.log(
        `✗ Database connection: FAILED — ${error.message}`,
      );
    } finally {
      await prisma.$disconnect().catch(() => {});
    }
  } else {
    console.log(
      "✗ Database connection skipped because DATABASE_URL is invalid.",
    );
  }

  // ----------------------------------------------------
  // SUPABASE CONFIGURATION
  // ----------------------------------------------------

  const supabaseUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || "";

  if (
    supabaseUrl.startsWith("https://") &&
    supabaseUrl.includes("supabase")
  ) {
    console.log("✓ Supabase URL looks valid");
  } else {
    console.log(
      "✗ Supabase URL missing or invalid",
    );
  }

  // ----------------------------------------------------
  // FINAL RESULT
  // ----------------------------------------------------

  const failedChecks = checks.filter((check) => !check.ok);

  const allCoreChecksPassed =
    failedChecks.length === 0 &&
    dbValidation.ok;

  if (allCoreChecksPassed) {
    console.log(
      "\n✓ CMS configuration checks passed.",
    );
  } else {
    console.log(
      "\n✗ CMS has configuration issues. Fix the failed checks and run the doctor again.",
    );

    process.exitCode = 1;
  }
}

// ------------------------------------------------------
// 6. BOOTSTRAP ADMIN COMMAND
// ------------------------------------------------------

async function runBootstrap() {
  console.log("\n=== OpenPost CMS Bootstrap Admin ===\n");

  const email =
    process.env.BOOTSTRAP_ADMIN_EMAIL ||
    getArg("--email") ||
    process.env.ADMIN_EMAIL;

  const password =
    process.env.BOOTSTRAP_ADMIN_PASSWORD ||
    getArg("--password");

  const displayName =
    process.env.BOOTSTRAP_ADMIN_NAME ||
    getArg("--name") ||
    "Admin";

  const projectName =
    getArg("--project") ||
    process.env.BOOTSTRAP_PROJECT_NAME ||
    "Main Publication";

  const projectSlug =
    getArg("--slug") ||
    process.env.BOOTSTRAP_PROJECT_SLUG ||
    "main-publication";

  if (!email) {
    console.error(
      "✗ Missing admin email. Use --email or BOOTSTRAP_ADMIN_EMAIL.",
    );

    console.log(
      'Example: npm run cms:bootstrap -- --email admin@example.com --password "your-password"',
    );

    process.exitCode = 1;
    return;
  }

  if (!databaseUrl) {
    console.error(
      "✗ DATABASE_URL is missing. Check your .env.local file.",
    );

    process.exitCode = 1;
    return;
  }

  const dbValidation = validateDatabaseUrl();

  if (!dbValidation.ok) {
    console.error(
      `✗ ${dbValidation.message}`,
    );

    process.exitCode = 1;
    return;
  }

  try {
    await prisma.$connect();

    console.log("✓ Database connected");

    // Check existing owners and projects
    const ownerCount = await prisma.projectMember
      .count({
        where: { role: "OWNER" as any },
      })
      .catch(() => 0);

    const projectCount = await prisma.project
      .count()
      .catch(() => 0);

    if (
      ownerCount > 0 &&
      projectCount > 0 &&
      getArg("--force") !== "true"
    ) {
      console.log(
        `Found ${ownerCount} existing OWNER(s) and ${projectCount} project(s).`,
      );

      console.log(
        "Bootstrap will continue, but check that you are using the correct admin email.",
      );
    }

    const cleanEmail = email.toLowerCase().trim();

    // --------------------------------------------------
    // FIND OR CREATE PROFILE
    // --------------------------------------------------

    let profile = await prisma.profile.findUnique({
      where: { email: cleanEmail },
    });

    let userId: string;

    if (profile) {
      console.log(
        `Found existing profile ${profile.id} (${profile.email})`,
      );

      userId = profile.id;

      if (profile.status !== "approved") {
        profile = await prisma.profile.update({
          where: { id: profile.id },
          data: { status: "approved" },
        });

        console.log("✓ Updated profile status to approved");
      }
    } else {
      const supabaseUrl =
        process.env.NEXT_PUBLIC_SUPABASE_URL;

      const serviceKey =
        process.env.SUPABASE_SERVICE_ROLE_KEY;

      let supabaseUserId: string | null = null;

      if (supabaseUrl && serviceKey && password) {
        try {
          const { createClient } = await import(
            "@supabase/supabase-js"
          );

          const admin = createClient(
            supabaseUrl,
            serviceKey,
          );

          const { data, error } =
            await admin.auth.admin.createUser({
              email: cleanEmail,
              password,
              email_confirm: true,
              user_metadata: {
                display_name: displayName,
              },
            });

          if (error) {
            console.warn(
              `Supabase createUser returned: ${error.message}`,
            );

            // Check whether the Supabase user already exists
            const { data: listData, error: listError } =
              await admin.auth.admin.listUsers();

            if (!listError) {
              const existingUser = listData.users.find(
                (user) =>
                  user.email?.toLowerCase() === cleanEmail,
              );

              if (existingUser) {
                supabaseUserId = existingUser.id;

                console.log(
                  "Found existing Supabase Auth user.",
                );
              }
            }
          } else if (data.user) {
            supabaseUserId = data.user.id;

            console.log(
              "✓ Created Supabase Auth user",
            );
          }
        } catch (error: any) {
          console.warn(
            `Supabase admin creation failed: ${error.message}`,
          );
        }
      } else {
        console.warn(
          "Supabase URL, service role key, or admin password is missing. A Supabase Auth user could not be created.",
        );
      }

      if (!supabaseUserId) {
        throw new Error(
          "Could not create or find the Supabase Auth user. Check NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and the admin password in .env.local. No profile was created.",
        );
      }

      userId = supabaseUserId;

      profile = await prisma.profile.create({
        data: {
          id: userId,
          email: cleanEmail,
          displayName,
          status: "approved",
        },
      });

      console.log(
        `✓ Created profile ${profile.id}`,
      );

      // Create or update local user record
      await prisma.user.upsert({
        where: { email: cleanEmail },

        create: {
          id: userId,
          email: cleanEmail,
          name: displayName,
          passwordHash: "",
          role: "OWNER" as any,
        },

        update: {
          name: displayName,
        },
      }).catch((error: any) => {
        console.warn(
          `User record could not be created or updated: ${error.message}`,
        );
      });
    }

    // --------------------------------------------------
    // FIND OR CREATE PROJECT
    // --------------------------------------------------

    let project = await prisma.project.findUnique({
      where: { slug: projectSlug },
    });

    if (!project) {
      const existingProject =
        await prisma.project.findFirst({
          orderBy: { createdAt: "asc" },
        });

      if (existingProject) {
        project = existingProject;

        console.log(
          `Using existing project ${project.id} (${project.slug})`,
        );

        const existingMember =
          await prisma.projectMember.findUnique({
            where: {
              projectId_userId: {
                projectId: project.id,
                userId,
              },
            },
          });

        if (!existingMember) {
          await prisma.projectMember.create({
            data: {
              projectId: project.id,
              userId,
              role: "OWNER" as any,
            },
          });

          console.log(
            `✓ Added ${cleanEmail} as OWNER to existing project`,
          );
        } else if (
          (existingMember as any).role !== "OWNER"
        ) {
          await prisma.projectMember.update({
            where: {
              projectId_userId: {
                projectId: project.id,
                userId,
              },
            },
            data: {
              role: "OWNER" as any,
            },
          });

          console.log(
            `✓ Promoted ${cleanEmail} to OWNER`,
          );
        }
      } else {
        project = await prisma.project.create({
          data: {
            name: projectName,
            slug: projectSlug,
            ownerId: userId,
            settings: {},
          },
        });

        console.log(
          `✓ Created project ${project.id} (${project.slug})`,
        );

        await prisma.projectMember.create({
          data: {
            projectId: project.id,
            userId,
            role: "OWNER" as any,
          },
        });

        console.log(
          `✓ Added ${cleanEmail} as OWNER`,
        );
      }
    } else {
      console.log(
        `Found project ${project.id} (${project.slug})`,
      );

      const existingMember =
        await prisma.projectMember.findUnique({
          where: {
            projectId_userId: {
              projectId: project.id,
              userId,
            },
          },
        });

      if (!existingMember) {
        await prisma.projectMember.create({
          data: {
            projectId: project.id,
            userId,
            role: "OWNER" as any,
          },
        });

        console.log(
          `✓ Added ${cleanEmail} as OWNER to project`,
        );
      } else if (
        (existingMember as any).role !== "OWNER"
      ) {
        await prisma.projectMember.update({
          where: {
            projectId_userId: {
              projectId: project.id,
              userId,
            },
          },
          data: {
            role: "OWNER" as any,
          },
        });

        console.log(
          `✓ Promoted ${cleanEmail} to OWNER`,
        );
      }
    }

    // --------------------------------------------------
    // AUDIT LOG
    // --------------------------------------------------

    await prisma.auditLog.create({
      data: {
        actorId: userId,
        projectId: project.id,
        action: "bootstrap.owner_created",
        targetId: userId,
        metadata: {
          email: cleanEmail,
          projectSlug,
        },
      },
    }).catch((error: any) => {
      console.warn(
        `Audit log could not be created: ${error.message}`,
      );
    });

    console.log(
      `\n✓ Bootstrap complete — ${cleanEmail} is OWNER of project ${project.slug}`,
    );

    console.log(
      "You can now log in using the Supabase Auth email and password.",
    );
  } catch (error: any) {
    console.error(
      "\n✗ Bootstrap failed:",
      error.message,
    );

    process.exitCode = 1;
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}

// ------------------------------------------------------
// 7. MAIN COMMAND
// ------------------------------------------------------

async function main() {
  const command = process.argv[2] || "doctor";

  if (command === "doctor") {
    await runDoctor();
  } else if (
    command === "bootstrap" ||
    command === "bootstrap:admin" ||
    command === "admin:create"
  ) {
    await runBootstrap();
  } else {
    console.log(
      `Unknown command: ${command}. Available commands: doctor, bootstrap`,
    );

    process.exitCode = 1;
  }
}

main().catch(async (error) => {
  console.error("Unexpected error:", error);

  await prisma.$disconnect().catch(() => {});

  process.exitCode = 1;
});