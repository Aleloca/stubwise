import { parseRepoUrl } from "./provider.js";

const SHA = /^[0-9a-f]{7,64}$/i;
const ZERO = /^0+$/;

/**
 * Il link alle modifiche di un rilascio da push (rilasci unici, 29 nov 2026):
 * il confronto `from..to` sul provider, o il commit `to` da solo quando `from`
 * manca (o è tutto zeri: un ramo appena creato). Va in `releases.pr_url`, che
 * resta NOT NULL perché il server del rollback lo valida come URL. Gli sha
 * entrano nell'URL solo se sono esadecimali.
 */
export function changesUrl(provider: "github" | "bitbucket", repoUrl: string, from: string | null, to: string): string {
  if (!SHA.test(to) || (from !== null && !SHA.test(from))) throw new Error("changesUrl: sha non valido");
  const { host, owner, repo } = parseRepoUrl(repoUrl);
  const base = `https://${host}/${owner}/${repo}`;
  const start = from === null || ZERO.test(from) ? null : from;
  if (provider === "github") return start ? `${base}/compare/${start}...${to}` : `${base}/commit/${to}`;
  return start ? `${base}/branches/compare/${to}%0D${start}` : `${base}/commits/${to}`;
}
