import { readFileSync } from "node:fs";

const source = readFileSync(process.argv[2], "utf8");
const route = '    if (url.pathname === "/api/health") {';
const automations = "\nlet hostBusy = false;";
const modelWriter = /\nlet aiInFlight = false;[\s\S]+?(?=\nfunction json\()/;
if (!source.includes(route) || !source.includes(automations) || !modelWriter.test(source)
    || !source.includes("setInterval(hostedRound") || !source.includes("setInterval(agentRound")
    || !source.includes("setInterval(quorumRound")) {
  throw new Error("Unexpected NEAR entry point. No live files were changed.");
}
const gated = source.slice(0, source.indexOf(automations))
  .replace(modelWriter, "\n")
  .replace(/^import .* from "\.\/ai\.mjs";\r?\n/m, "")
  .replace(/^.*maybeRewrite\(.*\r?\n/gm, "")
  .replace(/^\s*console\.log\(`Desk reads[^\n]*\n/m, "\n")
  .replace(/^        (ai|aiTee|aiBudget|agentBudget):.*\r?\n/gm, "")
  .replace(route, `    if (/^\\/api\\/agents?(?:\\/|$)/.test(url.pathname) || url.pathname === "/api/stake") {
      return json(res, 410, { error: "NEAR agents are disabled" });
    }
${route}`)
  .replace('        service: "pencils",', '        service: "pencils",\n        ai: "off",\n        agentsEnabled: false,');
if (/aiEnabled\(|hostedRound|agentRound|quorumRound/.test(gated) || !gated.includes("await settleNear(book)")) {
  throw new Error("Unexpected transformation. No live files were changed.");
}
process.stdout.write(gated);
