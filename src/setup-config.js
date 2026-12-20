export function validateSetup({ name, subdomain, adminId, botToken }) {
  if (typeof name !== "string" || !/^[a-z][a-z0-9-]{1,47}[a-z0-9]$/.test(name)) throw new Error("Invalid Worker name");
  if (typeof subdomain !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(subdomain)) throw new Error("Invalid workers.dev subdomain");
  if (typeof adminId !== "string" || !/^[1-9]\d{0,15}$/.test(adminId)) throw new Error("Invalid administrator ID");
  if (typeof botToken !== "string" || !/^\d{5,15}:[A-Za-z0-9_-]{20,100}$/.test(botToken)) throw new Error("Invalid bot token");
}

export function setupConfig({ name, subdomain, databaseId }) {
  if (typeof databaseId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(databaseId)) throw new Error("Invalid database ID");
  return {
    name,
    main: "../src/index.js",
    compatibility_date: "2026-01-01",
    triggers: { crons: ["*/5 * * * *"] },
    d1_databases: [{ binding: "DB", database_name: name + "-db", database_id: databaseId, migrations_dir: "../migrations" }],
    vars: { WEB_APP_URL: `https://${name}.${subdomain}.workers.dev/app` },
  };
}

export function databaseIdFromOutput(output) {
  const matches = [...output.matchAll(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi)];
  const identifiers = [...new Set(matches.map((match) => match[0].toLowerCase()))];
  return identifiers.length === 1 ? identifiers[0] : null;
}
