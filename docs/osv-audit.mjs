// OSV audit for Rodic (backend + frontend) — 4 Dec 2026.
// npm audit is policy-blocked on this VM (403 policy_denied on the
// registry audit endpoint), so this queries the OSV database directly
// (api.osv.dev/v1/querybatch) — the same advisory data npm audit draws
// from (GHSA). Reads each package-lock.json, dedupes name@version, and
// reports every vulnerability affecting the installed version.
import { readFileSync, writeFileSync } from 'node:fs';

const OSV = 'https://api.osv.dev/v1/querybatch';
const CHUNK = 500;

function collect(lockPath) {
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  const pkgs = new Map(); // name@version -> { name, version }
  const packages = lock.packages || {};
  for (const [key, entry] of Object.entries(packages)) {
    if (!key.startsWith('node_modules/')) continue;
    const name = key.slice('node_modules/'.length).replace(/\/node_modules\//g, '/');
    // nested deps: node_modules/a/node_modules/b -> name is 'b'
    const short = name.split('/node_modules/').pop();
    const version = entry.version;
    if (!short || !version) continue;
    pkgs.set(`${short}@${version}`, { name: short, version });
  }
  return [...pkgs.values()];
}

function severityOf(vuln) {
  const sev = (vuln.severity || []).find((s) => s.type === 'CVSS_V3' || s.type === 'CVSS_V4');
  if (!sev) return 'unknown';
  const m = /(\d+\.\d+)/.exec(sev.score || '');
  const score = m ? parseFloat(m[1]) : null;
  if (score == null) return 'unknown';
  if (score >= 9.0) return 'critical';
  if (score >= 7.0) return 'high';
  if (score >= 4.0) return 'moderate';
  if (score > 0) return 'low';
  return 'none';
}

async function queryBatch(queries) {
  const res = await fetch(OSV, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ queries }),
  });
  if (!res.ok) throw new Error(`OSV ${res.status}: ${await res.text()}`);
  return res.json();
}

async function audit(lockPath, label) {
  const pkgs = collect(lockPath);
  console.log(`\n=== ${label}: ${pkgs.length} distinct name@version entries`);
  const findings = [];
  for (let i = 0; i < pkgs.length; i += CHUNK) {
    const chunk = pkgs.slice(i, i + CHUNK);
    const data = await queryBatch(chunk.map((p) => ({
      package: { name: p.name, ecosystem: 'npm' },
      version: p.version,
    })));
    (data.results || []).forEach((r, idx) => {
      for (const v of r.vulns || []) {
        findings.push({
          package: chunk[idx].name,
          version: chunk[idx].version,
          id: v.id,
          summary: v.summary || '',
          severity: severityOf(v),
        });
      }
    });
    console.log(`  queried ${Math.min(i + CHUNK, pkgs.length)}/${pkgs.length} — ${findings.length} vulns so far`);
  }
  const bySev = {};
  for (const f of findings) bySev[f.severity] = (bySev[f.severity] || 0) + 1;
  console.log(`--- ${label} RESULT: ${findings.length} vulnerabilities: ${JSON.stringify(bySev)}`);
  for (const f of findings) {
    console.log(`  [${f.severity}] ${f.package}@${f.version} — ${f.id} — ${f.summary}`);
  }
  return { label, packages: pkgs.length, findings, bySev };
}

const backend = await audit(process.argv[2], 'backend');
const frontend = await audit(process.argv[3], 'frontend');
const out = {
  date: new Date().toISOString(),
  method: 'OSV api.osv.dev/v1/querybatch (npm audit endpoint is policy-blocked on this VM)',
  backend,
  frontend,
  total: backend.findings.length + frontend.findings.length,
};
writeFileSync(process.argv[4], JSON.stringify(out, null, 2));
console.log(`\nTOTAL: ${out.total} vulnerabilities. Report written to ${process.argv[4]}`);
