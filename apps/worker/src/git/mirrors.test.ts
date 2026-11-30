import { execa } from "execa";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BranchNotFoundError,
  GitCommandError,
  InvalidBranchNameError,
  InvalidDefaultBranchError,
  InvalidShaError,
  InvalidTargetBranchError,
  MAX_DIFF_CHARS,
  MirrorManager,
  MirrorNotFoundError,
  mirrorRemoteUrl,
  mirrorSlug,
  type MirrorProject,
  normalizeNumstatPath,
  PushRejectedError,
} from "./mirrors.js";

// I test usano repo git locali REALI (niente rete): un bare repo in tmpdir fa
// da "origin" upstream, seedato con commit veri via execa. Gli URL file:// non
// richiedono auth: l'iniezione dell'header è unit-testata in @stubwise/git
// (getAuthHeader) e qui tramite il test di redazione (clone https verso una
// porta chiusa su localhost, che fallisce senza toccare la rete esterna).

// Ogni test spawna decine di processi git reali: quando la suite completa
// gira in parallelo (es. accanto ai test queue su Docker) i 5s di default
// non bastano sotto carico.
vi.setConfig({ testTimeout: 60_000 });

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execa("git", args, { cwd });
  return stdout;
}

const COMMIT_ARGS = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];

interface Upstream {
  dir: string;
  url: string;
  /** Aggiunge un commit su main nell'upstream e restituisce lo sha. */
  addCommit: (fileName: string, content: string) => Promise<string>;
  /**
   * Crea (o riallinea) `branch` dalla main corrente, ci committa un file, lo
   * pusha e torna su main. Restituisce lo sha del commit: simula la source
   * branch di una PR non ancora mergiata.
   */
  addCommitOnBranch: (branch: string, fileName: string, content: string) => Promise<string>;
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "stubwise-mirrors-test-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function makeUpstream(root: string, name = "upstream"): Promise<Upstream> {
  const dir = join(root, `${name}.git`);
  await execa("git", ["init", "--bare", "-b", "main", dir]);
  const work = join(root, `${name}-seed-work`);
  await execa("git", ["init", "-b", "main", work]);
  await git(["remote", "add", "origin", dir], work);
  const addCommit = async (fileName: string, content: string): Promise<string> => {
    await writeFile(join(work, fileName), content);
    await git(["add", "."], work);
    await git([...COMMIT_ARGS, "commit", "-m", `add ${fileName}`], work);
    await git(["push", "origin", "main"], work);
    return git(["rev-parse", "HEAD"], work);
  };
  const addCommitOnBranch = async (branch: string, fileName: string, content: string): Promise<string> => {
    await git(["switch", "-C", branch, "main"], work);
    await writeFile(join(work, fileName), content);
    await git(["add", "."], work);
    await git([...COMMIT_ARGS, "commit", "-m", `add ${fileName}`], work);
    await git(["push", "origin", branch], work);
    const sha = await git(["rev-parse", "HEAD"], work);
    await git(["switch", "main"], work);
    return sha;
  };
  await addCommit("README.md", "hello\n");
  return { dir, url: pathToFileURL(dir).href, addCommit, addCommitOnBranch };
}

function projectFor(upstream: Upstream): MirrorProject {
  return {
    provider: "github",
    repoUrl: upstream.url,
    defaultBranch: "main",
    credentials: { token: "irrelevant-for-file-urls" },
  };
}

async function makeFixture(): Promise<{ manager: MirrorManager; upstream: Upstream; mirrorsDir: string }> {
  const root = await makeRoot();
  const upstream = await makeUpstream(root);
  const mirrorsDir = join(root, "mirrors");
  return { manager: new MirrorManager({ mirrorsDir }), upstream, mirrorsDir };
}

describe("mirrorSlug", () => {
  it("deriva uno slug stabile e filesystem-safe dall'URL del repo", () => {
    const slug = mirrorSlug("https://github.com/acme/my-repo");
    expect(slug).toMatch(/^[a-z0-9._-]+$/);
    expect(slug).toContain("github.com");
    expect(slug).toContain("acme");
    expect(slug).toContain("my-repo");
    expect(mirrorSlug("https://github.com/acme/my-repo")).toBe(slug);
  });

  it("distingue URL diversi anche quando la sanitizzazione li renderebbe uguali", () => {
    expect(mirrorSlug("https://github.com/acme/my-repo")).not.toBe(
      mirrorSlug("https://github.com/acme/my_repo")
    );
    expect(mirrorSlug("https://github.com/acme/my-repo")).not.toBe(
      mirrorSlug("https://github.com/acme-my/repo")
    );
  });
});

describe("mirrorRemoteUrl", () => {
  it("restituisce un URL https privo di credenziali", () => {
    const url = mirrorRemoteUrl({
      provider: "github",
      repoUrl: "https://github.com/acme/repo",
      defaultBranch: "main",
      credentials: { token: "sekret-token" },
    });
    expect(url).toBe("https://github.com/acme/repo.git");
    expect(url).not.toContain("sekret-token");
  });

  it("lascia invariati gli URL non-https (fixture file:// nei test)", () => {
    const repoUrl = "file:///tmp/upstream.git";
    expect(
      mirrorRemoteUrl({
        provider: "github",
        repoUrl,
        defaultBranch: "main",
        credentials: { token: "t" },
      })
    ).toBe(repoUrl);
  });
});

describe("MirrorManager.ensureMirror", () => {
  it("clona bare al primo uso, con remote credential-free", async () => {
    const { manager, upstream, mirrorsDir } = await makeFixture();
    const project = projectFor(upstream);

    const dir = await manager.ensureMirror(project);

    expect(dir.startsWith(mirrorsDir)).toBe(true);
    expect(existsSync(join(dir, "HEAD"))).toBe(true);
    expect(await git(["rev-parse", "--is-bare-repository"], dir)).toBe("true");
    // Il remote salvato nella config del mirror NON deve contenere credenziali.
    const remoteUrl = await git(["config", "remote.origin.url"], dir);
    expect(remoteUrl).toBe(upstream.url);
    expect(remoteUrl).not.toContain("irrelevant-for-file-urls");
  });

  it("crea la directory dei mirror con permessi 0700 (difesa in profondità)", async () => {
    const { manager, upstream, mirrorsDir } = await makeFixture();
    await manager.ensureMirror(projectFor(upstream));
    const mode = (await stat(mirrorsDir)).mode & 0o777;
    expect(mode).toBe(0o700);
  });

  it("restringe a 0700 anche una mirrorsDir preesistente con permessi larghi", async () => {
    const root = await makeRoot();
    const upstream = await makeUpstream(root);
    const mirrorsDir = join(root, "mirrors");
    await mkdir(mirrorsDir, { recursive: true, mode: 0o755 });
    const manager = new MirrorManager({ mirrorsDir });

    await manager.ensureMirror(projectFor(upstream));

    expect((await stat(mirrorsDir)).mode & 0o777).toBe(0o700);
  });

  it("area 9, F6: removeMirror toglie il mirror dell'URL, ed è idempotente", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);
    const dir = await manager.ensureMirror(project);
    expect(existsSync(dir)).toBe(true);
    await manager.removeMirror(project.repoUrl);
    expect(existsSync(dir)).toBe(false);
    await manager.removeMirror(project.repoUrl);
  });

  it("ai successivi fa fetch --prune e vede i nuovi commit upstream", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);

    const dir = await manager.ensureMirror(project);
    const firstSha = await git(["rev-parse", "main"], dir);

    const newSha = await upstream.addCommit("feature.txt", "new stuff\n");
    expect(newSha).not.toBe(firstSha);

    const dirAgain = await manager.ensureMirror(project);
    expect(dirAgain).toBe(dir);
    expect(await git(["rev-parse", "main"], dir)).toBe(newSha);
  });

  it("ripulisce i worktree orfani (dir sparita) che bloccherebbero il fetch --prune", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);
    const dir = await manager.ensureMirror(project);

    // Simula il worktree di un fix lasciato orfano: lo crea su un branch
    // stubwise/* e poi ne CANCELLA la directory (come quando il worker si riavvia
    // e la dir effimera in /tmp sparisce). La registrazione resta e tiene
    // "checked out" il branch: senza prune, il fetch --prune fallirebbe (exit 128).
    const wtDir = join(dir, "..", "orphan-wt");
    await git(["worktree", "add", "--quiet", "-b", "stubwise/ticket-1", wtDir, "main"], dir);
    await rm(wtDir, { recursive: true, force: true });

    const newSha = await upstream.addCommit("post-orphan.txt", "x\n");
    // Deve riuscire (prune + fetch) e vedere i nuovi commit upstream.
    await expect(manager.ensureMirror(project)).resolves.toBe(dir);
    expect(await git(["rev-parse", "main"], dir)).toBe(newSha);
  });

  it("serializza chiamate concorrenti sullo stesso repo (entrambe riescono)", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);

    const dirs = await Promise.all([
      manager.ensureMirror(project),
      manager.ensureMirror(project),
      manager.ensureMirror(project),
    ]);

    expect(new Set(dirs).size).toBe(1);
    const dir = dirs[0] as string;
    // Il mirror è integro e aggiornabile dopo le chiamate concorrenti.
    expect(await git(["rev-parse", "--is-bare-repository"], dir)).toBe("true");
    await expect(manager.ensureMirror(project)).resolves.toBe(dir);
  });

  it("ripulisce la directory se il clone fallisce e non espone le credenziali nell'errore", async () => {
    const root = await makeRoot();
    const mirrorsDir = join(root, "mirrors");
    const manager = new MirrorManager({ mirrorsDir, fetchTimeoutMs: 30_000, cloneTimeoutMs: 30_000 });
    const token = "super-secret-token";
    // Porta chiusa su localhost: il clone https fallisce subito, niente rete esterna.
    const project: MirrorProject = {
      provider: "github",
      repoUrl: "https://127.0.0.1:1/acme/repo",
      defaultBranch: "main",
      credentials: { token },
    };

    const error = await manager.ensureMirror(project).then(
      () => null,
      (e: unknown) => e
    );

    expect(error).toBeInstanceOf(GitCommandError);
    const message = (error as GitCommandError).message;
    // L'auth viaggia via env (GIT_CONFIG_*), quindi il comando echeggiato
    // nell'errore non deve contenere né http.extraheader né l'header...
    expect(message).not.toContain("http.extraheader");
    expect(message).not.toContain("Authorization");
    // ...e né il token né la sua forma base64 compaiono nell'errore.
    expect(message).not.toContain(token);
    expect(message).not.toContain(Buffer.from(`x-access-token:${token}`).toString("base64"));
    // Nessun residuo parziale: un retry ripartirà da un clone pulito.
    expect(existsSync(manager.mirrorDirFor(project))).toBe(false);
  });
});

describe("MirrorManager.withWorktree", () => {
  it("crea un worktree sul default branch con il nuovo branch attivo e restituisce il risultato di fn", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);

    let seenDir = "";
    let seenBranch = "";
    let seenReadme = false;
    const result = await manager.withWorktree(project, "stubwise/ticket-7", async (dir) => {
      seenDir = dir;
      seenBranch = await git(["rev-parse", "--abbrev-ref", "HEAD"], dir);
      seenReadme = existsSync(join(dir, "README.md"));
      return 42;
    });

    expect(result).toBe(42);
    expect(seenBranch).toBe("stubwise/ticket-7");
    expect(seenReadme).toBe(true);
    // Il worktree è stato rimosso...
    expect(existsSync(seenDir)).toBe(false);
    // ...e anche il branch effimero nel mirror è stato ripulito.
    const mirrorDir = manager.mirrorDirFor(project);
    expect(await git(["branch", "--list", "stubwise/ticket-7"], mirrorDir)).toBe("");
    expect(await git(["worktree", "list", "--porcelain"], mirrorDir)).not.toContain(seenDir);
  });

  it("rimuove sempre il worktree e il branch anche se fn lancia", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);

    let seenDir = "";
    const boom = new Error("fn esplosa");
    await expect(
      manager.withWorktree(project, "stubwise/ticket-8", async (dir) => {
        seenDir = dir;
        throw boom;
      })
    ).rejects.toBe(boom);

    expect(seenDir).not.toBe("");
    expect(existsSync(seenDir)).toBe(false);
    const mirrorDir = manager.mirrorDirFor(project);
    expect(await git(["branch", "--list", "stubwise/ticket-8"], mirrorDir)).toBe("");
    expect(await git(["worktree", "list", "--porcelain"], mirrorDir)).not.toContain(seenDir);
  });

  it("rifiuta un defaultBranch malevolo che inizia con '-' senza passarlo a git", async () => {
    const { manager, upstream } = await makeFixture();
    let called = false;
    for (const defaultBranch of ["--orphan", "-b", ""]) {
      const project: MirrorProject = { ...projectFor(upstream), defaultBranch };
      await expect(
        manager.withWorktree(project, "stubwise/ticket-evil", async () => {
          called = true;
        })
      ).rejects.toBeInstanceOf(InvalidDefaultBranchError);
    }
    expect(called).toBe(false);
  });

  it("rifiuta nomi branch non stubwise/ senza eseguire fn", async () => {
    const { manager, upstream } = await makeFixture();
    let called = false;
    await expect(
      manager.withWorktree(projectFor(upstream), "feature/x", async () => {
        called = true;
      })
    ).rejects.toBeInstanceOf(InvalidBranchNameError);
    expect(called).toBe(false);
  });
});

describe("MirrorManager.withWorktreeAtSha", () => {
  it("monta un worktree detached allo sha e lo rimuove alla fine", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);
    const shaA = await upstream.addCommit("a.txt", "alpha\n");
    await upstream.addCommit("b.txt", "beta\n");

    let seenDir = "";
    let seenHead = "";
    let seenA = false;
    let seenB = true;
    const result = await manager.withWorktreeAtSha(project, shaA, async (dir) => {
      seenDir = dir;
      seenHead = await git(["rev-parse", "HEAD"], dir);
      seenA = existsSync(join(dir, "a.txt"));
      seenB = existsSync(join(dir, "b.txt"));
      return 7;
    });

    expect(result).toBe(7);
    // HEAD è ESATTAMENTE lo sha richiesto (detached), non la punta di main...
    expect(seenHead).toBe(shaA);
    expect(seenA).toBe(true);
    // ...quindi il file del commit successivo non esiste nel worktree.
    expect(seenB).toBe(false);
    // Il worktree è stato rimosso e deregistrato dal mirror.
    expect(existsSync(seenDir)).toBe(false);
    const mirrorDir = manager.mirrorDirFor(project);
    expect(await git(["worktree", "list", "--porcelain"], mirrorDir)).not.toContain(seenDir);
  });

  it("rifiuta uno sha malformato con InvalidShaError senza eseguire alcun comando git", async () => {
    const root = await makeRoot();
    const mirrorsDir = join(root, "mirrors");
    const manager = new MirrorManager({ mirrorsDir });
    const project: MirrorProject = {
      provider: "github",
      repoUrl: "https://github.com/acme/repo",
      defaultBranch: "main",
      credentials: { token: "t" },
    };

    let called = false;
    for (const sha of ["not-a-sha; rm -rf /", "", "--all", "HEAD", "abc123"]) {
      await expect(
        manager.withWorktreeAtSha(project, sha, async () => {
          called = true;
        })
      ).rejects.toBeInstanceOf(InvalidShaError);
    }
    expect(called).toBe(false);
    // Nessun ensureMirror (quindi nessun comando git): la mirrorsDir non esiste.
    expect(existsSync(mirrorsDir)).toBe(false);
  });

  it("rimuove il worktree anche se fn lancia", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);
    const sha = await upstream.addCommit("a.txt", "alpha\n");

    let seenDir = "";
    const boom = new Error("fn esplosa");
    await expect(
      manager.withWorktreeAtSha(project, sha, async (dir) => {
        seenDir = dir;
        throw boom;
      })
    ).rejects.toBe(boom);

    expect(seenDir).not.toBe("");
    expect(existsSync(seenDir)).toBe(false);
    const mirrorDir = manager.mirrorDirFor(project);
    expect(await git(["worktree", "list", "--porcelain"], mirrorDir)).not.toContain(seenDir);
  });
});

describe("MirrorManager.getPrDiff", () => {
  it("ritorna il diff dal merge-base col branch target", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);
    // feature parte dalla main corrente (seed); poi main avanza da sola.
    const shaC = await upstream.addCommitOnBranch("feature", "feature.txt", "nuova feature\n");
    await upstream.addCommit("main-only.txt", "solo main\n");

    const { diff, truncated } = await manager.getPrDiff(project, shaC, "main");

    // Il diff è dal merge-base (il seed), non dalla punta di main: contiene la
    // feature ma NON i commit successivi di main.
    expect(diff).toContain("feature.txt");
    expect(diff).not.toContain("main-only.txt");
    expect(truncated).toBe(false);
  });

  it("tronca i diff enormi e segnala truncated", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);
    const shaBig = await upstream.addCommitOnBranch(
      "big",
      "big.txt",
      `${"x".repeat(MAX_DIFF_CHARS + 50_000)}\n`
    );

    const { diff, truncated } = await manager.getPrDiff(project, shaBig, "main");

    expect(truncated).toBe(true);
    expect(diff.length).toBe(MAX_DIFF_CHARS);
  });

  it("rifiuta sha e target branch malformati con errori tipati, senza comandi git", async () => {
    const root = await makeRoot();
    const mirrorsDir = join(root, "mirrors");
    const manager = new MirrorManager({ mirrorsDir });
    const project: MirrorProject = {
      provider: "github",
      repoUrl: "https://github.com/acme/repo",
      defaultBranch: "main",
      credentials: { token: "t" },
    };
    const validSha = "a".repeat(40);

    for (const target of ["-evil", "a..b", "", "spazio no", "a//b", "-"]) {
      await expect(manager.getPrDiff(project, validSha, target)).rejects.toBeInstanceOf(
        InvalidTargetBranchError
      );
    }
    await expect(manager.getPrDiff(project, "not-a-sha", "main")).rejects.toBeInstanceOf(InvalidShaError);
    // Nessun ensureMirror (quindi nessun comando git): la mirrorsDir non esiste.
    expect(existsSync(mirrorsDir)).toBe(false);
  });
});

describe("MirrorManager.getCommitDiff", () => {
  it("ritorna il diff del singolo commit (header + righe modificate) non troncato", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);
    const sha = await upstream.addCommit("greeting.txt", "ciao mondo\n");

    const { diff, truncated } = await manager.getCommitDiff(project, sha);

    // `git show` include l'header del commit (sha completo) e il diff.
    expect(diff).toContain(sha);
    expect(diff).toContain("greeting.txt");
    expect(diff).toContain("+ciao mondo");
    expect(truncated).toBe(false);
  });

  it("tronca i commit enormi a MAX_DIFF_CHARS e segnala truncated", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);
    const shaBig = await upstream.addCommit("big.txt", `${"x".repeat(MAX_DIFF_CHARS + 50_000)}\n`);

    const { diff, truncated } = await manager.getCommitDiff(project, shaBig);

    expect(truncated).toBe(true);
    expect(diff.length).toBe(MAX_DIFF_CHARS);
  });

  it("rifiuta uno sha malformato con InvalidShaError senza eseguire alcun comando git", async () => {
    const root = await makeRoot();
    const mirrorsDir = join(root, "mirrors");
    const manager = new MirrorManager({ mirrorsDir });
    const project: MirrorProject = {
      provider: "github",
      repoUrl: "https://github.com/acme/repo",
      defaultBranch: "main",
      credentials: { token: "t" },
    };

    await expect(manager.getCommitDiff(project, "not-a-sha")).rejects.toBeInstanceOf(InvalidShaError);
    // Nessun ensureMirror (quindi nessun comando git): la mirrorsDir non esiste.
    expect(existsSync(mirrorsDir)).toBe(false);
  });

  it("con skipFetch legge dal mirror GIÀ montato senza rifare il fetch", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);
    const sha = await upstream.addCommit("greeting.txt", "ciao mondo\n");
    // Monta+fetcha il mirror una volta: lo sha è ora presente nell'object store.
    await manager.ensureMirror(project);

    // Commit pushato DOPO il montaggio: NON è nel mirror finché non si rifetcha.
    const laterSha = await upstream.addCommit("later.txt", "dopo\n");

    // skipFetch: ritorna il diff del commit già presente, senza toccare la rete.
    const { diff, truncated } = await manager.getCommitDiff(project, sha, { skipFetch: true });
    expect(diff).toContain("greeting.txt");
    expect(diff).toContain(sha);
    expect(truncated).toBe(false);

    // Prova che NON è stato fatto fetch: il commit nuovo è irraggiungibile con
    // skipFetch (git show fallisce), mentre col default (fetch) diventa visibile.
    const err = await manager.getCommitDiff(project, laterSha, { skipFetch: true }).then(
      () => null,
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(GitCommandError);

    const { diff: laterDiff } = await manager.getCommitDiff(project, laterSha);
    expect(laterDiff).toContain("later.txt");
  });
});

describe("MirrorManager.getChangedFiles", () => {
  it("ritorna i file cambiati tra due commit (mirror aggiornato via ensureMirror)", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);

    // README.md è già nel seed (primo commit di makeUpstream).
    const fromSha = await upstream.addCommit("a.txt", "alpha\n");
    await upstream.addCommit("b.txt", "beta\n");
    const toSha = await upstream.addCommit("c.txt", "gamma\n");

    const changed = await manager.getChangedFiles(project, fromSha, toSha);

    // ensureMirror ha fatto fetch: i nuovi commit upstream sono visibili.
    expect(changed.sort()).toEqual(["b.txt", "c.txt"]);
    // Nessuna riga vuota nel risultato.
    expect(changed.every((f) => f.length > 0)).toBe(true);
  });

  it("propaga l'errore se uno degli sha non è raggiungibile nel mirror", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);
    const realSha = await git(["rev-parse", "main"], await manager.ensureMirror(project));

    const error = await manager.getChangedFiles(project, "0".repeat(40), realSha).then(
      () => null,
      (e: unknown) => e
    );

    expect(error).toBeInstanceOf(GitCommandError);
  });
});

describe("MirrorManager.getCommitMessages", () => {
  it("ritorna sha+subject dei commit nel range, dal più recente", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);

    const fromSha = await upstream.addCommit("a.txt", "alpha\n");
    const midSha = await upstream.addCommit("b.txt", "beta\n");
    const toSha = await upstream.addCommit("c.txt", "gamma\n");

    const commits = await manager.getCommitMessages(project, fromSha, toSha);

    // Range esclusivo su fromSha: solo i due commit successivi, recente prima.
    expect(commits).toEqual([
      { sha: toSha, subject: "add c.txt" },
      { sha: midSha, subject: "add b.txt" },
    ]);
  });

  it("ritorna lista vuota quando from==to (nessun commit nel range)", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);
    const sha = await upstream.addCommit("a.txt", "alpha\n");

    expect(await manager.getCommitMessages(project, sha, sha)).toEqual([]);
  });

  it("preserva subject con spazi (split solo sul primo TAB)", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);
    const fromSha = await git(["rev-parse", "main"], await manager.ensureMirror(project));
    // Commit con un subject che contiene spazi multipli.
    const toSha = await upstream.addCommit("multi word.txt", "x\n");

    const commits = await manager.getCommitMessages(project, fromSha, toSha);
    expect(commits).toEqual([{ sha: toSha, subject: "add multi word.txt" }]);
  });

  it("propaga l'errore se uno degli sha non è raggiungibile nel mirror", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);
    const realSha = await git(["rev-parse", "main"], await manager.ensureMirror(project));

    const error = await manager.getCommitMessages(project, "0".repeat(40), realSha).then(
      () => null,
      (e: unknown) => e
    );

    expect(error).toBeInstanceOf(GitCommandError);
  });
});

describe("MirrorManager.getCommitsInRange", () => {
  // Setup dedicato: un upstream con commit ad author-date/autori CONTROLLATI
  // (via GIT_AUTHOR_DATE/GIT_COMMITTER_DATE), così da poter asserire la finestra.
  async function commitWithDate(
    work: string,
    opts: { file: string; content: string | Buffer; name: string; email: string; date: string; message: string }
  ): Promise<string> {
    await writeFile(join(work, opts.file), opts.content);
    await git(["add", "."], work);
    await execa(
      "git",
      ["-c", `user.name=${opts.name}`, "-c", `user.email=${opts.email}`, "commit", "-m", opts.message],
      { cwd: work, env: { GIT_AUTHOR_DATE: opts.date, GIT_COMMITTER_DATE: opts.date } }
    );
    const { stdout } = await execa("git", ["rev-parse", "HEAD"], { cwd: work });
    return stdout;
  }

  async function makeDatedUpstream(): Promise<{ manager: MirrorManager; project: MirrorProject; work: string }> {
    const root = await makeRoot();
    const bare = join(root, "up.git");
    await execa("git", ["init", "--bare", "-b", "main", bare]);
    const work = join(root, "work");
    await execa("git", ["init", "-b", "main", work]);
    await git(["remote", "add", "origin", bare], work);
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const project: MirrorProject = {
      provider: "github",
      repoUrl: pathToFileURL(bare).href,
      defaultBranch: "main",
      credentials: { token: "t" },
    };
    return { manager, project, work };
  }

  const SINCE = new Date("2026-07-10T00:00:00Z");
  const UNTIL = new Date("2026-07-11T00:00:00Z");

  it("ritorna solo i commit dentro la finestra, con autore/email/data/subject e additions", async () => {
    const { manager, project, work } = await makeDatedUpstream();
    // Fuori finestra (prima di SINCE).
    await commitWithDate(work, {
      file: "old.txt",
      content: "old\n",
      name: "Old Dev",
      email: "old@x.it",
      date: "2026-07-09T12:00:00Z",
      message: "chore: vecchio",
    });
    // Dentro la finestra.
    const inSha = await commitWithDate(work, {
      file: "new.txt",
      content: "line1\nline2\nline3\n",
      name: "Dev X",
      email: "dev@x.it",
      date: "2026-07-10T12:00:00Z",
      message: "feat: nuova feature",
    });
    await git(["push", "origin", "main"], work);

    const commits = await manager.getCommitsInRange(project, SINCE, UNTIL);

    expect(commits).toHaveLength(1);
    expect(commits[0]!.sha).toBe(inSha);
    expect(commits[0]!.authorName).toBe("Dev X");
    expect(commits[0]!.authorEmail).toBe("dev@x.it");
    expect(commits[0]!.subject).toBe("feat: nuova feature");
    expect(commits[0]!.date).toContain("2026-07-10");
    expect(commits[0]!.isMerge).toBe(false);
    expect(commits[0]!.additions).toBe(3);
    expect(commits[0]!.deletions).toBe(0);
  });

  it("marca isMerge sui merge commit (più di un parent)", async () => {
    const { manager, project, work } = await makeDatedUpstream();
    await commitWithDate(work, {
      file: "base.txt",
      content: "base\n",
      name: "Dev",
      email: "dev@x.it",
      date: "2026-07-10T08:00:00Z",
      message: "base",
    });
    await git(["switch", "-C", "feature", "main"], work);
    await commitWithDate(work, {
      file: "feat.txt",
      content: "feat\n",
      name: "Dev",
      email: "dev@x.it",
      date: "2026-07-10T09:00:00Z",
      message: "on feature",
    });
    await git(["switch", "main"], work);
    // Merge non fast-forward: genera un commit con due parent. Data controllata.
    await execa(
      "git",
      ["-c", "user.name=Dev", "-c", "user.email=dev@x.it", "merge", "--no-ff", "-m", "merge feature", "feature"],
      { cwd: work, env: { GIT_AUTHOR_DATE: "2026-07-10T10:00:00Z", GIT_COMMITTER_DATE: "2026-07-10T10:00:00Z" } }
    );
    await git(["push", "origin", "main"], work);

    const commits = await manager.getCommitsInRange(project, SINCE, UNTIL);
    const merge = commits.find((c) => c.subject === "merge feature");
    expect(merge).toBeDefined();
    expect(merge!.isMerge).toBe(true);
    // I commit non-merge nella finestra non sono flaggati.
    expect(commits.filter((c) => c.subject !== "merge feature").every((c) => !c.isMerge)).toBe(true);
  });

  it("conta 0 righe per i file binari (numstat '-') ma include comunque il commit", async () => {
    const { manager, project, work } = await makeDatedUpstream();
    // Un file con byte NUL è rilevato binario da git → numstat "-\t-".
    await commitWithDate(work, {
      file: "blob.bin",
      content: Buffer.from([0, 1, 2, 0, 255, 0, 42]),
      name: "Dev",
      email: "dev@x.it",
      date: "2026-07-10T12:00:00Z",
      message: "add binary",
    });
    await git(["push", "origin", "main"], work);

    const commits = await manager.getCommitsInRange(project, SINCE, UNTIL);
    expect(commits).toHaveLength(1);
    expect(commits[0]!.subject).toBe("add binary");
    expect(commits[0]!.additions).toBe(0);
    expect(commits[0]!.deletions).toBe(0);
  });

  // Commit con author-date e committer-date DISTINTE: fissa la semantica del
  // filtro (git usa la committer date) e del campo `date` riportato.
  async function commitWithSplitDate(
    work: string,
    opts: {
      file: string;
      content: string;
      name: string;
      email: string;
      authorDate: string;
      committerDate: string;
      message: string;
    }
  ): Promise<string> {
    await writeFile(join(work, opts.file), opts.content);
    await git(["add", "."], work);
    await execa(
      "git",
      ["-c", `user.name=${opts.name}`, "-c", `user.email=${opts.email}`, "commit", "-m", opts.message],
      { cwd: work, env: { GIT_AUTHOR_DATE: opts.authorDate, GIT_COMMITTER_DATE: opts.committerDate } }
    );
    const { stdout } = await execa("git", ["rev-parse", "HEAD"], { cwd: work });
    return stdout;
  }

  it("filtra e riporta la COMMITTER date: author fuori finestra, committer dentro ⇒ incluso", async () => {
    const { manager, project, work } = await makeDatedUpstream();
    // Author date PRIMA della finestra, committer date DENTRO: git filtra sulla
    // committer date, quindi il commit deve essere incluso.
    const sha = await commitWithSplitDate(work, {
      file: "rebased.txt",
      content: "x\n",
      name: "Dev X",
      email: "dev@x.it",
      authorDate: "2026-07-09T12:00:00Z", // fuori (prima di SINCE)
      committerDate: "2026-07-10T12:00:00Z", // dentro
      message: "feat: cherry-picked",
    });
    await git(["push", "origin", "main"], work);

    const commits = await manager.getCommitsInRange(project, SINCE, UNTIL);

    expect(commits).toHaveLength(1);
    expect(commits[0]!.sha).toBe(sha);
    // Il campo `date` è la COMMITTER date (dentro finestra), non l'author date.
    expect(commits[0]!.date).toContain("2026-07-10");
    expect(commits[0]!.date).not.toContain("2026-07-09");
  });

  it("caso simmetrico: author dentro, committer fuori ⇒ escluso", async () => {
    const { manager, project, work } = await makeDatedUpstream();
    // Author date DENTRO la finestra ma committer date PRIMA: il filtro sulla
    // committer date lo esclude.
    await commitWithSplitDate(work, {
      file: "amended.txt",
      content: "y\n",
      name: "Dev Y",
      email: "y@x.it",
      authorDate: "2026-07-10T12:00:00Z", // dentro
      committerDate: "2026-07-09T12:00:00Z", // fuori (prima di SINCE)
      message: "feat: author dentro committer fuori",
    });
    await git(["push", "origin", "main"], work);

    expect(await manager.getCommitsInRange(project, SINCE, UNTIL)).toEqual([]);
  });

  it("ritorna lista vuota quando nessun commit cade nella finestra", async () => {
    const { manager, project, work } = await makeDatedUpstream();
    await commitWithDate(work, {
      file: "old.txt",
      content: "old\n",
      name: "Dev",
      email: "dev@x.it",
      date: "2026-07-09T12:00:00Z",
      message: "prima della finestra",
    });
    await git(["push", "origin", "main"], work);

    expect(await manager.getCommitsInRange(project, SINCE, UNTIL)).toEqual([]);
  });
});

describe("MirrorManager.getCommitRefsInRange", () => {
  // Variante LEGGERA per il recount: stessa finestra/branch di getCommitsInRange
  // ma solo sha/committer-date/isMerge (nessun --numstat). Setup con date
  // controllate via GIT_COMMITTER_DATE, come per getCommitsInRange.
  async function commitWithDate(
    work: string,
    opts: { file: string; content: string; name: string; email: string; date: string; message: string }
  ): Promise<string> {
    await writeFile(join(work, opts.file), opts.content);
    await git(["add", "."], work);
    await execa(
      "git",
      ["-c", `user.name=${opts.name}`, "-c", `user.email=${opts.email}`, "commit", "-m", opts.message],
      { cwd: work, env: { GIT_AUTHOR_DATE: opts.date, GIT_COMMITTER_DATE: opts.date } }
    );
    const { stdout } = await execa("git", ["rev-parse", "HEAD"], { cwd: work });
    return stdout;
  }

  async function makeDatedUpstream(): Promise<{ manager: MirrorManager; project: MirrorProject; work: string }> {
    const root = await makeRoot();
    const bare = join(root, "up.git");
    await execa("git", ["init", "--bare", "-b", "main", bare]);
    const work = join(root, "work");
    await execa("git", ["init", "-b", "main", work]);
    await git(["remote", "add", "origin", bare], work);
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const project: MirrorProject = {
      provider: "github",
      repoUrl: pathToFileURL(bare).href,
      defaultBranch: "main",
      credentials: { token: "t" },
    };
    return { manager, project, work };
  }

  const SINCE = new Date("2026-07-10T00:00:00Z");
  const UNTIL = new Date("2026-07-11T00:00:00Z");

  it("ritorna SOLO sha/committer-date/isMerge dei commit nella finestra (nessun campo di numstat)", async () => {
    const { manager, project, work } = await makeDatedUpstream();
    // Fuori finestra (prima di SINCE): non deve comparire.
    await commitWithDate(work, {
      file: "old.txt",
      content: "old\n",
      name: "Old Dev",
      email: "old@x.it",
      date: "2026-07-09T12:00:00Z",
      message: "chore: vecchio",
    });
    // Dentro la finestra, con più righe: additions NON conta (niente --numstat).
    const inSha = await commitWithDate(work, {
      file: "new.txt",
      content: "line1\nline2\nline3\n",
      name: "Dev X",
      email: "dev@x.it",
      date: "2026-07-10T12:00:00Z",
      message: "feat: nuova feature",
    });
    await git(["push", "origin", "main"], work);

    const refs = await manager.getCommitRefsInRange(project, SINCE, UNTIL);

    expect(refs).toHaveLength(1);
    // La ref ha ESATTAMENTE i tre campi leggeri: nessun additions/deletions/autore.
    expect(Object.keys(refs[0]!).sort()).toEqual(["date", "isMerge", "sha"]);
    expect(refs[0]!.sha).toBe(inSha);
    expect(refs[0]!.date).toContain("2026-07-10"); // committer date ISO (%cI).
    expect(refs[0]!.isMerge).toBe(false);
  });

  it("marca isMerge sui merge commit (più di un parent)", async () => {
    const { manager, project, work } = await makeDatedUpstream();
    await commitWithDate(work, {
      file: "base.txt",
      content: "base\n",
      name: "Dev",
      email: "dev@x.it",
      date: "2026-07-10T08:00:00Z",
      message: "base",
    });
    await git(["switch", "-C", "feature", "main"], work);
    await commitWithDate(work, {
      file: "feat.txt",
      content: "feat\n",
      name: "Dev",
      email: "dev@x.it",
      date: "2026-07-10T09:00:00Z",
      message: "on feature",
    });
    await git(["switch", "main"], work);
    await execa(
      "git",
      ["-c", "user.name=Dev", "-c", "user.email=dev@x.it", "merge", "--no-ff", "-m", "merge feature", "feature"],
      { cwd: work, env: { GIT_AUTHOR_DATE: "2026-07-10T10:00:00Z", GIT_COMMITTER_DATE: "2026-07-10T10:00:00Z" } }
    );
    await git(["push", "origin", "main"], work);

    const refs = await manager.getCommitRefsInRange(project, SINCE, UNTIL);
    // Il merge (2 parent) è flaggato; i commit ordinari no.
    expect(refs.some((r) => r.isMerge)).toBe(true);
    expect(refs.filter((r) => r.isMerge)).toHaveLength(1);
  });

  it("ritorna lista vuota quando nessun commit cade nella finestra", async () => {
    const { manager, project, work } = await makeDatedUpstream();
    await commitWithDate(work, {
      file: "old.txt",
      content: "old\n",
      name: "Dev",
      email: "dev@x.it",
      date: "2026-07-09T12:00:00Z",
      message: "prima della finestra",
    });
    await git(["push", "origin", "main"], work);

    expect(await manager.getCommitRefsInRange(project, SINCE, UNTIL)).toEqual([]);
  });
});

describe("MirrorManager.pushBranch", () => {
  it("pubblica il branch sull'upstream (push eseguito nel mirror, object store condiviso col worktree)", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);

    let pushedSha = "";
    await manager.withWorktree(project, "stubwise/ticket-9", async (dir) => {
      await writeFile(join(dir, "fix.txt"), "fixed\n");
      await git(["add", "."], dir);
      await git([...COMMIT_ARGS, "commit", "-m", "fix: il bug"], dir);
      pushedSha = await git(["rev-parse", "HEAD"], dir);
      await manager.pushBranch(project, "stubwise/ticket-9");
    });

    expect(pushedSha).not.toBe("");
    expect(await git(["rev-parse", "refs/heads/stubwise/ticket-9"], upstream.dir)).toBe(pushedSha);
    // main upstream non è stato toccato dal push (niente push --mirror).
    expect(await git(["rev-parse", "main"], upstream.dir)).not.toBe(pushedSha);
  });

  it("rifiuta branch che non iniziano con stubwise/ prima di qualunque invocazione git", async () => {
    const root = await makeRoot();
    // mirrorsDir vuota e nessun ensureMirror: se la validazione non venisse
    // prima di tutto, otterremmo un errore "mirror inesistente", non
    // InvalidBranchNameError.
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const project: MirrorProject = {
      provider: "github",
      repoUrl: "https://github.com/acme/repo",
      defaultBranch: "main",
      credentials: { token: "t" },
    };

    for (const branch of ["main", "feature/stubwise", "stubwise", ""]) {
      await expect(manager.pushBranch(project, branch)).rejects.toBeInstanceOf(InvalidBranchNameError);
    }
  });

  it("rifiuta nomi branch con caratteri pericolosi anche se col prefisso giusto", async () => {
    const root = await makeRoot();
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const project: MirrorProject = {
      provider: "github",
      repoUrl: "https://github.com/acme/repo",
      defaultBranch: "main",
      credentials: { token: "t" },
    };

    for (const branch of ["stubwise/a..b", "stubwise/-evil", "stubwise/spazio no", "stubwise/x;rm"]) {
      await expect(manager.pushBranch(project, branch)).rejects.toBeInstanceOf(InvalidBranchNameError);
    }
  });

  it("fallisce con MirrorNotFoundError se il mirror non esiste ancora", async () => {
    const root = await makeRoot();
    const mirrorsDir = join(root, "mirrors");
    await mkdir(mirrorsDir, { recursive: true });
    const manager = new MirrorManager({ mirrorsDir });
    const project: MirrorProject = {
      provider: "github",
      repoUrl: "https://github.com/acme/repo",
      defaultBranch: "main",
      credentials: { token: "t" },
    };

    const error = await manager.pushBranch(project, "stubwise/ticket-1").then(
      () => null,
      (e: unknown) => e
    );
    expect(error).toBeInstanceOf(MirrorNotFoundError);
    expect((error as Error).message).toMatch(/mirror/i);
  });
});

describe("MirrorManager.withProjectWorktrees", () => {
  it("materializza un worktree per repo sotto la stessa parent dir, ognuno sul branch dato", async () => {
    const root = await makeRoot();
    const upA = await makeUpstream(root, "repo-a");
    const upB = await makeUpstream(root, "repo-b");
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const repos = [projectFor(upA), projectFor(upB)];

    let seenParent = "";
    const seen: { dir: string; branch: string; readme: boolean; underParent: boolean }[] = [];
    await manager.withProjectWorktrees(repos, "stubwise/ticket-42", async ({ parentDir, worktrees }) => {
      seenParent = parentDir;
      expect(worktrees).toHaveLength(2);
      // La lista rispecchia l'ordine dei repo passati.
      expect(worktrees.map((w) => w.project.repoUrl)).toEqual([upA.url, upB.url]);
      for (const wt of worktrees) {
        // Sottocartella deterministica per-repo (lo stesso slug del mirror).
        expect(wt.dir).toBe(join(parentDir, mirrorSlug(wt.project.repoUrl)));
        seen.push({
          dir: wt.dir,
          branch: await git(["rev-parse", "--abbrev-ref", "HEAD"], wt.dir),
          readme: existsSync(join(wt.dir, "README.md")),
          underParent: wt.dir.startsWith(parentDir + "/"),
        });
      }
    });

    expect(seen).toHaveLength(2);
    for (const s of seen) {
      expect(s.branch).toBe("stubwise/ticket-42");
      expect(s.readme).toBe(true);
      expect(s.underParent).toBe(true);
    }
    // I due worktree stanno in sottocartelle distinte della stessa parent.
    expect(seen[0]?.dir).not.toBe(seen[1]?.dir);
    expect(seenParent).not.toBe("");
  });

  it("un commit in un worktree e pushBranch di quel repo pubblica sul suo upstream", async () => {
    const root = await makeRoot();
    const upA = await makeUpstream(root, "repo-a");
    const upB = await makeUpstream(root, "repo-b");
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const projA = projectFor(upA);
    const projB = projectFor(upB);

    let pushedSha = "";
    await manager.withProjectWorktrees([projA, projB], "stubwise/ticket-77", async ({ worktrees }) => {
      const wtA = worktrees.find((w) => w.project.repoUrl === upA.url)!;
      await writeFile(join(wtA.dir, "fix.txt"), "fixed\n");
      await git(["add", "."], wtA.dir);
      await git([...COMMIT_ARGS, "commit", "-m", "fix: bug in A"], wtA.dir);
      pushedSha = await git(["rev-parse", "HEAD"], wtA.dir);
      await manager.pushBranch(projA, "stubwise/ticket-77");
    });

    // Il branch vive nel mirror di A e il push l'ha portato sul suo upstream.
    expect(pushedSha).not.toBe("");
    expect(await git(["rev-parse", "refs/heads/stubwise/ticket-77"], upA.dir)).toBe(pushedSha);
    // L'upstream di B NON ha il branch (push è per-repo).
    expect(await git(["branch", "--list", "stubwise/ticket-77"], upB.dir)).toBe("");
  });

  it("rimuove tutti i worktree, i branch effimeri e la parent dir dopo fn", async () => {
    const root = await makeRoot();
    const upA = await makeUpstream(root, "repo-a");
    const upB = await makeUpstream(root, "repo-b");
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const projA = projectFor(upA);
    const projB = projectFor(upB);

    let parent = "";
    const dirs: string[] = [];
    await manager.withProjectWorktrees([projA, projB], "stubwise/ticket-88", async (ctx) => {
      parent = ctx.parentDir;
      for (const wt of ctx.worktrees) dirs.push(wt.dir);
    });

    // Parent dir e worktree rimossi.
    expect(existsSync(parent)).toBe(false);
    for (const d of dirs) expect(existsSync(d)).toBe(false);
    // Branch effimeri ripuliti da entrambi i mirror, nessun worktree registrato.
    for (const p of [projA, projB]) {
      const mirrorDir = manager.mirrorDirFor(p);
      expect(await git(["branch", "--list", "stubwise/ticket-88"], mirrorDir)).toBe("");
      expect(await git(["worktree", "list", "--porcelain"], mirrorDir)).not.toContain(parent);
    }
  });

  it("pulisce worktree e parent dir anche se fn lancia", async () => {
    const root = await makeRoot();
    const upA = await makeUpstream(root, "repo-a");
    const upB = await makeUpstream(root, "repo-b");
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const repos = [projectFor(upA), projectFor(upB)];

    let parent = "";
    const boom = new Error("fn esplosa");
    await expect(
      manager.withProjectWorktrees(repos, "stubwise/ticket-99", async (ctx) => {
        parent = ctx.parentDir;
        throw boom;
      })
    ).rejects.toBe(boom);

    expect(parent).not.toBe("");
    expect(existsSync(parent)).toBe(false);
    for (const p of repos) {
      const mirrorDir = manager.mirrorDirFor(p);
      expect(await git(["branch", "--list", "stubwise/ticket-99"], mirrorDir)).toBe("");
    }
  });

  it("se un repo non si aggancia a metà setup, smonta i worktree già creati, rimuove la parent dir e rilancia", async () => {
    const root = await makeRoot();
    const upA = await makeUpstream(root, "repo-a");
    const upB = await makeUpstream(root, "repo-b");
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const projA = projectFor(upA);
    // Il secondo repo ha un defaultBranch inesistente: il `worktree add` su
    // refs/heads/<default> fallisce → setup fallito dopo aver aperto il 1°.
    const projBad: MirrorProject = { ...projectFor(upB), defaultBranch: "does-not-exist" };

    let fnCalled = false;
    let openedDirA = "";
    const error = await manager
      .withProjectWorktrees([projA, projBad], "stubwise/ticket-mid", async ({ worktrees }) => {
        fnCalled = true;
        openedDirA = worktrees[0]?.dir ?? "";
      })
      .then(
        () => null,
        (e: unknown) => e
      );

    // fn non è mai stata invocata (setup incompleto) e l'errore è propagato.
    expect(fnCalled).toBe(false);
    expect(error).toBeInstanceOf(GitCommandError);
    // La parent dir non deve sopravvivere: la ricaviamo dal mirror di A, il cui
    // worktree già aperto deve essere stato smontato.
    expect(openedDirA).toBe("");
    const mirrorA = manager.mirrorDirFor(projA);
    // Nessun worktree residuo registrato nel mirror di A e branch ripulito.
    expect(await git(["worktree", "list", "--porcelain"], mirrorA)).not.toContain("stubwise-proj-");
    expect(await git(["branch", "--list", "stubwise/ticket-mid"], mirrorA)).toBe("");
  });
});

describe("MirrorManager.withProjectWorktrees — parentDir deterministica", () => {
  it("usa ESATTAMENTE la parent dir richiesta invece di una mkdtemp", async () => {
    const root = await makeRoot();
    const upA = await makeUpstream(root, "repo-a");
    const upB = await makeUpstream(root, "repo-b");
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const repos = [projectFor(upA), projectFor(upB)];
    const wanted = join(root, "stubwise-plan-job-1");

    let seenParent = "";
    const seenDirs: string[] = [];
    await manager.withProjectWorktrees(
      repos,
      "stubwise/ticket-101",
      async ({ parentDir, worktrees }) => {
        seenParent = parentDir;
        for (const wt of worktrees) seenDirs.push(wt.dir);
        // I worktree sono davvero materializzati SOTTO la dir richiesta.
        for (const wt of worktrees) expect(existsSync(join(wt.dir, ".git"))).toBe(true);
      },
      { parentDir: wanted }
    );

    expect(seenParent).toBe(wanted);
    expect(seenDirs).toHaveLength(2);
    for (const d of seenDirs) expect(d.startsWith(`${wanted}/`)).toBe(true);
  });

  it("se la dir esiste già la RIPULISCE: i residui di un run precedente spariscono", async () => {
    const root = await makeRoot();
    const upA = await makeUpstream(root, "repo-a");
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const wanted = join(root, "stubwise-plan-job-2");
    // Residuo di un run precedente: il file-bridge della domanda già registrata.
    // Se sopravvivesse, il tool ask_user del round successivo si rifiuterebbe
    // di sovrascriverlo e l'agente non potrebbe più fare domande.
    await mkdir(join(wanted, "sottocartella"), { recursive: true });
    await writeFile(join(wanted, ".stubwise-question.json"), '{"question":"vecchia"}');
    await writeFile(join(wanted, "sottocartella", "residuo.txt"), "vecchio");

    let leftovers: string[] = [];
    await manager.withProjectWorktrees(
      [projectFor(upA)],
      "stubwise/ticket-102",
      async ({ parentDir }) => {
        leftovers = [
          join(parentDir, ".stubwise-question.json"),
          join(parentDir, "sottocartella", "residuo.txt"),
        ].filter((p) => existsSync(p));
      },
      { parentDir: wanted }
    );

    expect(leftovers).toEqual([]);
  });

  it("rimuove comunque la parent dir richiesta alla fine (anche se fn lancia)", async () => {
    const root = await makeRoot();
    const upA = await makeUpstream(root, "repo-a");
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const proj = projectFor(upA);
    const wanted = join(root, "stubwise-plan-job-3");
    const boom = new Error("fn esplosa");

    await expect(
      manager.withProjectWorktrees(
        [proj],
        "stubwise/ticket-103",
        async () => {
          throw boom;
        },
        { parentDir: wanted }
      )
    ).rejects.toBe(boom);

    expect(existsSync(wanted)).toBe(false);
    const mirrorDir = manager.mirrorDirFor(proj);
    expect(await git(["branch", "--list", "stubwise/ticket-103"], mirrorDir)).toBe("");
  });

  it("la stessa parent dir è riusabile da due chiamate consecutive (ripresa della pianificazione)", async () => {
    const root = await makeRoot();
    const upA = await makeUpstream(root, "repo-a");
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const proj = projectFor(upA);
    const wanted = join(root, "stubwise-plan-job-4");

    const dirs: string[] = [];
    for (let i = 0; i < 2; i++) {
      await manager.withProjectWorktrees(
        [proj],
        "stubwise/ticket-104",
        async ({ worktrees }) => {
          dirs.push(worktrees[0]!.dir);
        },
        { parentDir: wanted }
      );
    }

    // Stesso path a entrambi i giri: la ripresa ritrova la cwd di prima.
    expect(dirs[0]).toBe(dirs[1]);
    expect(existsSync(wanted)).toBe(false);
  });

  it("senza opzioni resta il comportamento storico (mkdtemp in /tmp, dir diverse)", async () => {
    const root = await makeRoot();
    const upA = await makeUpstream(root, "repo-a");
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const proj = projectFor(upA);

    const parents: string[] = [];
    for (let i = 0; i < 2; i++) {
      await manager.withProjectWorktrees([proj], "stubwise/ticket-105", async ({ parentDir }) => {
        parents.push(parentDir);
      });
    }

    expect(parents[0]).not.toBe(parents[1]);
    for (const p of parents) expect(p.includes("stubwise-proj-")).toBe(true);
  });
});

describe("MirrorManager.openProjectWorktrees", () => {
  it("apre un worktree per repo sotto la parent DATA, e remove() smonta tutto (idempotente)", async () => {
    const root = await makeRoot();
    const upA = await makeUpstream(root, "repo-a");
    const upB = await makeUpstream(root, "repo-b");
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const parentDir = join(root, "refine", "sess-1");
    const handle = await manager.openProjectWorktrees(
      [
        { repositoryId: "a", name: "Repo A", project: projectFor(upA) },
        { repositoryId: "b", name: "Repo B", project: projectFor(upB) },
      ],
      "stubwise/backlog-refine-sess-1",
      parentDir,
    );
    expect(handle.dirs.map((d) => [d.repositoryId, d.name, d.dir])).toEqual([
      ["a", "Repo A", join(parentDir, mirrorSlug(upA.url))],
      ["b", "Repo B", join(parentDir, mirrorSlug(upB.url))],
    ]);
    for (const d of handle.dirs) {
      expect(await git(["rev-parse", "--abbrev-ref", "HEAD"], d.dir)).toBe("stubwise/backlog-refine-sess-1");
      expect(existsSync(join(d.dir, "README.md"))).toBe(true);
    }
    await handle.remove();
    await handle.remove();
    expect(existsSync(parentDir)).toBe(false);
  });

  it("riaprire lo STESSO percorso dopo un riavvio (dir rimasta sporca) funziona", async () => {
    const root = await makeRoot();
    const up = await makeUpstream(root, "repo-a");
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const parentDir = join(root, "refine", "sess-2");
    const repos = [{ repositoryId: "a", name: "A", project: projectFor(up) }];
    await manager.openProjectWorktrees(repos, "stubwise/backlog-refine-sess-2", parentDir); // mai rimosso: «crash»
    const again = await manager.openProjectWorktrees(repos, "stubwise/backlog-refine-sess-2", parentDir);
    expect(again.dirs[0]!.dir.startsWith(parentDir + "/")).toBe(true);
    await again.remove();
  });

  it("un repo che non si apre: smonta quelli già aperti e la parent, poi rilancia", async () => {
    const root = await makeRoot();
    const up = await makeUpstream(root, "repo-a");
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const parentDir = join(root, "refine", "sess-3");
    const broken = { ...projectFor(up), repoUrl: join(root, "non-esiste") };
    await expect(
      manager.openProjectWorktrees(
        [
          { repositoryId: "a", name: "A", project: projectFor(up) },
          { repositoryId: "x", name: "X", project: broken },
        ],
        "stubwise/backlog-refine-sess-3",
        parentDir,
      ),
    ).rejects.toThrow();
    expect(existsSync(parentDir)).toBe(false);
  });
});

/**
 * Clona l'upstream in una dir a parte, avanza `branch` di un commit e lo pusha:
 * è "qualcun altro" che lavora sul branch della PR mentre Stubwise ha il suo
 * worktree aperto. NON usa `addCommitOnBranch`, che ricrea il branch da main
 * (`switch -C`) e produrrebbe un push divergente già in partenza.
 */
async function advanceUpstreamBranch(root: string, upstream: Upstream, branch: string): Promise<string> {
  const clone = await mkdtemp(join(root, "concurrent-"));
  await execa("git", ["clone", "--quiet", upstream.dir, clone]);
  await git(["switch", branch], clone);
  await writeFile(join(clone, "concurrent.txt"), "da un collega\n");
  await git(["add", "."], clone);
  await git([...COMMIT_ARGS, "commit", "-m", "commit concorrente"], clone);
  await git(["push", "origin", branch], clone);
  return git(["rev-parse", "HEAD"], clone);
}

describe("MirrorManager — worktree sul branch esistente di una PR (fromExistingBranch)", () => {
  it("parte dalla head del branch della PR, non dal default", async () => {
    const root = await makeRoot();
    const upstream = await makeUpstream(root);
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const project = projectFor(upstream);
    const prSha = await upstream.addCommitOnBranch("stubwise/ticket-5", "fix.txt", "primo giro\n");
    // main avanza DOPO la creazione del branch: un worktree aperto sul default
    // avrebbe main-later.txt e NON fix.txt. Senza questo commit i due punti di
    // partenza coinciderebbero e il test passerebbe anche col codice sbagliato.
    await upstream.addCommit("main-later.txt", "solo su main\n");

    let seen: { head: string; branch: string; fix: boolean; mainOnly: boolean } | null = null;
    await manager.withProjectWorktrees(
      [project],
      "stubwise/ticket-5",
      async ({ worktrees }) => {
        const dir = worktrees[0]!.dir;
        seen = {
          head: await git(["rev-parse", "HEAD"], dir),
          branch: await git(["rev-parse", "--abbrev-ref", "HEAD"], dir),
          fix: existsSync(join(dir, "fix.txt")),
          mainOnly: existsSync(join(dir, "main-later.txt")),
        };
      },
      { fromExistingBranch: true },
    );

    expect(seen).toEqual({ head: prSha, branch: "stubwise/ticket-5", fix: true, mainOnly: false });
  });

  it("con un mirror già esistente parte dalla head AGGIORNATA dell'upstream, non dalla copia locale vecchia", async () => {
    const root = await makeRoot();
    const upstream = await makeUpstream(root);
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const project = projectFor(upstream);
    const oldSha = await upstream.addCommitOnBranch("stubwise/ticket-5", "fix.txt", "primo giro\n");
    // Il mirror nasce ORA e registra la head vecchia del branch.
    const mirrorDir = await manager.ensureMirror(project);
    expect(await git(["rev-parse", "refs/heads/stubwise/ticket-5"], mirrorDir)).toBe(oldSha);
    // Un collega pusha sul branch della PR: il mirror non lo sa ancora.
    const newSha = await advanceUpstreamBranch(root, upstream, "stubwise/ticket-5");

    let head = "";
    await manager.withProjectWorktrees(
      [project],
      "stubwise/ticket-5",
      async ({ worktrees }) => {
        head = await git(["rev-parse", "HEAD"], worktrees[0]!.dir);
      },
      { fromExistingBranch: true },
    );

    expect(head).toBe(newSha);
    expect(head).not.toBe(oldSha);
  });

  it("commit + push avanzano il branch della PR in fast-forward, senza force", async () => {
    const root = await makeRoot();
    const upstream = await makeUpstream(root);
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const project = projectFor(upstream);
    const prSha = await upstream.addCommitOnBranch("stubwise/ticket-5", "fix.txt", "primo giro\n");

    let pushedSha = "";
    await manager.withProjectWorktrees(
      [project],
      "stubwise/ticket-5",
      async ({ worktrees }) => {
        const dir = worktrees[0]!.dir;
        await writeFile(join(dir, "fix.txt"), "secondo giro\n");
        await git(["add", "."], dir);
        await git([...COMMIT_ARGS, "commit", "-m", "correzione"], dir);
        pushedSha = await git(["rev-parse", "HEAD"], dir);
        await manager.pushBranch(project, "stubwise/ticket-5");
      },
      { fromExistingBranch: true },
    );

    expect(await git(["rev-parse", "refs/heads/stubwise/ticket-5"], upstream.dir)).toBe(pushedSha);
    // Fast-forward: il genitore del commit pushato è la head di prima.
    expect(await git(["rev-parse", `${pushedSha}^`], upstream.dir)).toBe(prSha);
  });

  it("push rifiutato se il branch è avanzato sull'upstream nel frattempo: PushRejectedError, upstream intatto", async () => {
    const root = await makeRoot();
    const upstream = await makeUpstream(root);
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const project = projectFor(upstream);
    await upstream.addCommitOnBranch("stubwise/ticket-5", "fix.txt", "primo giro\n");

    let concurrentSha = "";
    const error = await manager
      .withProjectWorktrees(
        [project],
        "stubwise/ticket-5",
        async ({ worktrees }) => {
          const dir = worktrees[0]!.dir;
          concurrentSha = await advanceUpstreamBranch(root, upstream, "stubwise/ticket-5");
          await writeFile(join(dir, "fix.txt"), "secondo giro\n");
          await git(["add", "."], dir);
          await git([...COMMIT_ARGS, "commit", "-m", "correzione"], dir);
          await manager.pushBranch(project, "stubwise/ticket-5");
        },
        { fromExistingBranch: true },
      )
      .then(
        () => null,
        (e: unknown) => e,
      );

    expect(error).toBeInstanceOf(PushRejectedError);
    expect((error as PushRejectedError).branch).toBe("stubwise/ticket-5");
    // Hint spenti (advice.pushUpdateRejected=false): nei 500 caratteri di stderr
    // resta la riga `[rejected]`, non il paragrafo di consigli.
    expect((error as PushRejectedError).stderr).toContain("[rejected]");
    expect((error as PushRejectedError).stderr).not.toContain("hint:");
    // Resta un GitCommandError: i catch generici esistenti lo gestiscono come prima.
    expect(error).toBeInstanceOf(GitCommandError);
    // Mai force: il commit del collega è ancora la head dell'upstream.
    expect(await git(["rev-parse", "refs/heads/stubwise/ticket-5"], upstream.dir)).toBe(concurrentSha);
  });

  it("un push fallito per altre ragioni NON è un PushRejectedError e non espone le credenziali", async () => {
    const root = await makeRoot();
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors"), fetchTimeoutMs: 30_000 });
    const token = "super-secret-push-token";
    // Porta chiusa su localhost: il push https fallisce subito, niente rete esterna.
    const project: MirrorProject = {
      provider: "github",
      repoUrl: "https://127.0.0.1:1/acme/repo",
      defaultBranch: "main",
      credentials: { token },
    };
    // Mirror costruito a mano (ensureMirror clonerebbe dalla porta chiusa):
    // un bare con un branch stubwise/* e il remote https.
    const mirrorDir = manager.mirrorDirFor(project);
    await mkdir(join(root, "mirrors"), { recursive: true });
    await execa("git", ["init", "--bare", "-b", "main", mirrorDir]);
    await git(["remote", "add", "origin", "https://127.0.0.1:1/acme/repo.git"], mirrorDir);
    const seed = join(root, "seed");
    await execa("git", ["init", "-b", "stubwise/ticket-5", seed]);
    await writeFile(join(seed, "a.txt"), "a\n");
    await git(["add", "."], seed);
    await git([...COMMIT_ARGS, "commit", "-m", "a"], seed);
    await git(["push", mirrorDir, "stubwise/ticket-5"], seed);

    const error = await manager.pushBranch(project, "stubwise/ticket-5").then(
      () => null,
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(GitCommandError);
    expect(error).not.toBeInstanceOf(PushRejectedError);
    const message = (error as GitCommandError).message;
    expect(message).not.toContain(token);
    expect(message).not.toContain("Authorization");
    expect(message).not.toContain(Buffer.from(`x-access-token:${token}`).toString("base64"));
  });

  it("BranchNotFoundError se il branch non esiste nel mirror, senza eseguire fn", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);
    const fn = vi.fn();

    await expect(
      manager.withProjectWorktrees([project], "stubwise/ticket-404", fn, { fromExistingBranch: true }),
    ).rejects.toBeInstanceOf(BranchNotFoundError);
    expect(fn).not.toHaveBeenCalled();
    // Il mirror resta sano: nessun worktree registrato.
    expect(await git(["worktree", "list", "--porcelain"], manager.mirrorDirFor(project))).not.toContain("stubwise-proj-");
  });

  it("PR mergiata e branch cancellato sull'upstream: il fetch con --prune lo toglie dal mirror e dà BranchNotFoundError", async () => {
    const root = await makeRoot();
    const upstream = await makeUpstream(root);
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const project = projectFor(upstream);
    await upstream.addCommitOnBranch("stubwise/ticket-5", "fix.txt", "primo giro\n");
    // Il mirror nasce ORA e ha la copia del branch.
    const mirrorDir = await manager.ensureMirror(project);
    expect(await git(["branch", "--list", "stubwise/ticket-5"], mirrorDir)).not.toBe("");
    // La PR viene mergiata e il branch cancellato sull'upstream.
    await git(["branch", "-D", "stubwise/ticket-5"], upstream.dir);
    const fn = vi.fn();

    await expect(
      manager.withProjectWorktrees([project], "stubwise/ticket-5", fn, { fromExistingBranch: true }),
    ).rejects.toBeInstanceOf(BranchNotFoundError);
    expect(fn).not.toHaveBeenCalled();
  });

  it.each([
    { label: "mirror corrotto (exit 128)", exitCode: 128 as number | undefined },
    { label: "timeout (exit assente)", exitCode: undefined },
  ])("un errore di rev-parse diverso da 'ref assente' NON diventa BranchNotFoundError: $label", async ({ exitCode }) => {
    const root = await makeRoot();
    const upstream = await makeUpstream(root);
    await upstream.addCommitOnBranch("stubwise/ticket-5", "fix.txt", "primo giro\n");
    const failure = new GitCommandError("Comando fallito: git rev-parse", exitCode, "fatal: bad object");
    // Guasto simulato SOLO sul controllo del branch: tutto il resto è git vero.
    class FaultyMirrorManager extends MirrorManager {
      protected override git(
        args: string[],
        opts: Parameters<MirrorManager["git"]>[1],
      ): Promise<string> {
        if (args[0] === "rev-parse" && args.includes("--verify")) return Promise.reject(failure);
        return super.git(args, opts);
      }
    }
    const manager = new FaultyMirrorManager({ mirrorsDir: join(root, "mirrors") });
    const fn = vi.fn();

    const error = await manager
      .withProjectWorktrees([projectFor(upstream)], "stubwise/ticket-5", fn, { fromExistingBranch: true })
      .then(
        () => null,
        (e: unknown) => e,
      );

    expect(error).toBe(failure);
    expect(error).not.toBeInstanceOf(BranchNotFoundError);
    expect(fn).not.toHaveBeenCalled();
  });

  it("dopo la callback la copia locale del branch sparisce dal mirror ma il fetch successivo la ripristina", async () => {
    const root = await makeRoot();
    const upstream = await makeUpstream(root);
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const project = projectFor(upstream);
    await upstream.addCommitOnBranch("stubwise/ticket-5", "fix.txt", "primo giro\n");

    let pushedSha = "";
    await manager.withProjectWorktrees(
      [project],
      "stubwise/ticket-5",
      async ({ worktrees }) => {
        const dir = worktrees[0]!.dir;
        await writeFile(join(dir, "fix.txt"), "secondo giro\n");
        await git(["add", "."], dir);
        await git([...COMMIT_ARGS, "commit", "-m", "correzione"], dir);
        pushedSha = await git(["rev-parse", "HEAD"], dir);
        await manager.pushBranch(project, "stubwise/ticket-5");
      },
      { fromExistingBranch: true },
    );

    const mirrorDir = manager.mirrorDirFor(project);
    expect(await git(["branch", "--list", "stubwise/ticket-5"], mirrorDir)).toBe("");
    await manager.ensureMirror(project);
    expect(await git(["rev-parse", "refs/heads/stubwise/ticket-5"], mirrorDir)).toBe(pushedSha);
  });
});

describe("MirrorManager.resolveCommitSha", () => {
  it("risolve uno sha abbreviato (come quello dei webhook Bitbucket) nello sha completo", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);
    const sha = await upstream.addCommit("a.txt", "alpha\n");

    const resolved = await manager.resolveCommitSha(project, sha.slice(0, 12));
    expect(resolved).toBe(sha);
    expect(resolved).toHaveLength(40);
    expect(await manager.resolveCommitSha(project, sha)).toBe(sha);
  });

  it("rifiuta uno sha malformato con InvalidShaError prima di qualunque comando git", async () => {
    const root = await makeRoot();
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const project: MirrorProject = {
      provider: "github",
      repoUrl: "https://github.com/acme/repo",
      defaultBranch: "main",
      credentials: { token: "t" },
    };
    await expect(manager.resolveCommitSha(project, "--evil")).rejects.toBeInstanceOf(InvalidShaError);
    // Nessun comando git: il mirror non è stato nemmeno creato (niente clone verso github.com).
    expect(existsSync(manager.mirrorDirFor(project))).toBe(false);
  });
});

describe("runGit — ambiente", () => {
  it("git gira con LC_ALL=C anche se il processo ha un'altra locale (i rifiuti del push si riconoscono dal testo inglese)", async () => {
    const root = await makeRoot();
    class ProbeMirrorManager extends MirrorManager {
      probeLocale(cwd: string): Promise<string> {
        return this.git(["-c", 'alias.envprobe=!printf %s "$LC_ALL"', "envprobe"], { cwd });
      }
    }
    const manager = new ProbeMirrorManager({ mirrorsDir: join(root, "mirrors") });
    const previous = process.env.LC_ALL;
    process.env.LC_ALL = "it_IT.UTF-8";
    try {
      expect(await manager.probeLocale(root)).toBe("C");
    } finally {
      if (previous === undefined) delete process.env.LC_ALL;
      else process.env.LC_ALL = previous;
    }
  });
});

describe("MirrorManager.resolveBranchHead", () => {
  it("la head ATTUALE del branch sull'upstream, sha completo — anche dopo che qualcun altro ci ha pushato", async () => {
    const { manager, upstream } = await makeFixture();
    const project = projectFor(upstream);
    const branch = "stubwise/ticket-1";
    const first = await upstream.addCommitOnBranch(branch, "a.txt", "alpha\n");
    expect(await manager.resolveBranchHead(project, branch)).toBe(first);

    // Un collega pusha sul branch: il mirror si riallinea al fetch.
    const root = await makeRoot();
    const clone = join(root, "collega");
    await execa("git", ["clone", "--quiet", upstream.dir, clone]);
    await git(["switch", branch], clone);
    await writeFile(join(clone, "b.txt"), "beta\n");
    await git(["add", "."], clone);
    await git([...COMMIT_ARGS, "commit", "-m", "collega"], clone);
    await git(["push", "origin", branch], clone);
    const second = await git(["rev-parse", "HEAD"], clone);

    const resolved = await manager.resolveBranchHead(project, branch);
    expect(resolved).toBe(second);
    expect(resolved).toHaveLength(40);
  });

  it("branch assente sull'upstream: errore, mai uno sha di ripiego", async () => {
    const { manager, upstream } = await makeFixture();
    await expect(manager.resolveBranchHead(projectFor(upstream), "stubwise/ticket-99")).rejects.toThrow();
  });

  it("rifiuta un nome di branch non valido prima di qualunque comando git", async () => {
    const root = await makeRoot();
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const project: MirrorProject = {
      provider: "github",
      repoUrl: "https://github.com/acme/repo",
      defaultBranch: "main",
      credentials: { token: "t" },
    };
    await expect(manager.resolveBranchHead(project, "--evil")).rejects.toBeInstanceOf(InvalidBranchNameError);
    expect(existsSync(manager.mirrorDirFor(project))).toBe(false);
  });
});

describe("MirrorManager — branch di una PR ADOTTATA (6 ott 2026)", () => {
  const project: MirrorProject = {
    provider: "github",
    repoUrl: "https://github.com/acme/repo",
    defaultBranch: "main",
    credentials: { token: "t" },
  };

  it("senza `adopted` un branch di una persona resta rifiutato", async () => {
    const manager = new MirrorManager({ mirrorsDir: join(await makeRoot(), "mirrors") });
    await expect(manager.pushBranch(project, "feature/login")).rejects.toBeInstanceOf(InvalidBranchNameError);
  });

  it("con `adopted`: MAI force, MAI il default branch, mai un nome pericoloso — prima di qualunque git", async () => {
    const manager = new MirrorManager({ mirrorsDir: join(await makeRoot(), "mirrors") });
    await expect(manager.pushBranch(project, "feature/login", { adopted: true, force: true })).rejects.toBeInstanceOf(
      InvalidBranchNameError,
    );
    await expect(manager.pushBranch(project, "main", { adopted: true })).rejects.toBeInstanceOf(InvalidBranchNameError);
    for (const branch of ["a..b", "-evil", "spazio no", "x;rm", ""]) {
      await expect(manager.pushBranch(project, branch, { adopted: true })).rejects.toBeInstanceOf(InvalidBranchNameError);
    }
  });

  it("un branch adottato si apre SOLO dalla sua head, mai ricreato dal default", async () => {
    const manager = new MirrorManager({ mirrorsDir: join(await makeRoot(), "mirrors") });
    await expect(manager.openWorktree(project, "feature/login", { adopted: true })).rejects.toBeInstanceOf(
      InvalidBranchNameError,
    );
  });
});

// ---------------------------------------------------------------------------
// Giro notturno (Piano B, Task B2): scoperta dei commit dal mirror.
// ---------------------------------------------------------------------------

describe("MirrorManager — scoperta dei commit del giro notturno", () => {
  async function commitAt(
    work: string,
    opts: { files: Record<string, string | Buffer>; date: string; message: string }
  ): Promise<string> {
    for (const [file, content] of Object.entries(opts.files)) {
      await mkdir(join(work, file, ".."), { recursive: true });
      await writeFile(join(work, file), content);
    }
    await git(["add", "-A"], work);
    await execa("git", [...COMMIT_ARGS, "commit", "-m", opts.message], {
      cwd: work,
      env: { GIT_AUTHOR_DATE: opts.date, GIT_COMMITTER_DATE: opts.date },
    });
    return git(["rev-parse", "HEAD"], work);
  }

  async function mergeAt(work: string, branch: string, date: string): Promise<string> {
    await execa("git", [...COMMIT_ARGS, "merge", "--no-ff", "-m", `merge ${branch}`, branch], {
      cwd: work,
      env: { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    });
    return git(["rev-parse", "HEAD"], work);
  }

  async function makeWorkUpstream(): Promise<{ manager: MirrorManager; project: MirrorProject; work: string }> {
    const root = await makeRoot();
    const bare = join(root, "up.git");
    await execa("git", ["init", "--bare", "-b", "main", bare]);
    const work = join(root, "work");
    await execa("git", ["init", "-b", "main", work]);
    await git(["remote", "add", "origin", bare], work);
    const manager = new MirrorManager({ mirrorsDir: join(root, "mirrors") });
    const project: MirrorProject = {
      provider: "github",
      repoUrl: pathToFileURL(bare).href,
      defaultBranch: "main",
      credentials: { token: "t" },
    };
    return { manager, project, work };
  }

  const NOW = Date.now();
  const daysAgo = (d: number): string => new Date(NOW - d * 86_400_000).toISOString();

  describe("listRecentCommits", () => {
    it("tutti i branch, niente merge, numstat per file con rename e binario normalizzati", async () => {
      const { manager, project, work } = await makeWorkUpstream();
      await commitAt(work, {
        files: { "src/old.ts": "a\nb\nc\nd\ne\nf\ng\nh\n", "lib/x.ts": "x\n" },
        date: daysAgo(40),
        message: "base fuori finestra",
      });
      // Rename in sottocartella («src/{old.ts => new.ts}») con una riga cambiata.
      await git(["mv", "src/old.ts", "src/new.ts"], work);
      await writeFile(join(work, "src/new.ts"), "a\nb\nc\nd\ne\nf\ng\nH\n");
      // Rename di cartella («{lib => pkg}/x.ts»).
      await mkdir(join(work, "pkg"), { recursive: true });
      await git(["mv", "lib/x.ts", "pkg/x.ts"], work);
      const renameSha = await commitAt(work, { files: {}, date: daysAgo(3), message: "rename" });
      const binSha = await commitAt(work, {
        files: { "img/logo.bin": Buffer.from([0, 1, 2, 0, 255, 0, 42]) },
        date: daysAgo(2),
        message: "binario",
      });
      await git(["switch", "-C", "feature", "main"], work);
      const featSha = await commitAt(work, { files: { "feat.ts": "f\n" }, date: daysAgo(1), message: "feature" });
      await git(["switch", "main"], work);
      const mergeSha = await mergeAt(work, "feature", daysAgo(1));
      await git(["push", "origin", "main", "feature"], work);

      const commits = await manager.listRecentCommits(project, new Date(NOW - 10 * 86_400_000));
      const shas = commits.map((c) => c.sha);
      expect(shas).toContain(renameSha);
      expect(shas).toContain(binSha);
      expect(shas).toContain(featSha);
      // Merge esclusi; fuori finestra esclusi.
      expect(shas).not.toContain(mergeSha);
      expect(commits.some((c) => c.subject === "base fuori finestra")).toBe(false);
      expect(commits.every((c) => !c.isMerge)).toBe(true);

      const rename = commits.find((c) => c.sha === renameSha)!;
      const paths = rename.files.map((f) => f.path).sort();
      expect(paths).toEqual(["pkg/x.ts", "src/new.ts"]);
      const newTs = rename.files.find((f) => f.path === "src/new.ts")!;
      expect(newTs.additions).toBe(1);
      expect(newTs.deletions).toBe(1);
      expect(rename.additions).toBe(1);
      expect(rename.deletions).toBe(1);

      const bin = commits.find((c) => c.sha === binSha)!;
      expect(bin.files).toEqual([{ path: "img/logo.bin", additions: 0, deletions: 0 }]);
    });

    it("con skipFetch legge il mirror già montato senza fetch", async () => {
      const { manager, project, work } = await makeWorkUpstream();
      const first = await commitAt(work, { files: { "a.ts": "a\n" }, date: daysAgo(1), message: "primo" });
      await git(["push", "origin", "main"], work);
      await manager.ensureMirror(project);
      await commitAt(work, { files: { "b.ts": "b\n" }, date: daysAgo(0), message: "secondo" });
      await git(["push", "origin", "main"], work);

      const commits = await manager.listRecentCommits(project, new Date(NOW - 5 * 86_400_000), {
        skipFetch: true,
      });
      expect(commits.map((c) => c.sha)).toEqual([first]);
    });

    it("con skipFetch e nessun mirror: MirrorNotFoundError", async () => {
      const { manager, project } = await makeWorkUpstream();
      await expect(manager.listRecentCommits(project, new Date(), { skipFetch: true })).rejects.toBeInstanceOf(
        MirrorNotFoundError
      );
    });
  });

  describe("getCommitWithFiles", () => {
    it("un solo commit, anche fuori finestra, con i file", async () => {
      const { manager, project, work } = await makeWorkUpstream();
      const old = await commitAt(work, {
        files: { "src/a.ts": "1\n2\n" },
        date: "2025-01-01T10:00:00Z",
        message: "vecchio\tcon tab",
      });
      await commitAt(work, { files: { "b.ts": "b\n" }, date: daysAgo(0), message: "nuovo" });
      await git(["push", "origin", "main"], work);

      const c = await manager.getCommitWithFiles(project, old);
      expect(c.sha).toBe(old);
      expect(c.subject).toBe("vecchio\tcon tab");
      expect(c.authorEmail).toBe("test@example.com");
      expect(c.date).toContain("2025-01-01");
      expect(c.isMerge).toBe(false);
      expect(c.files).toEqual([{ path: "src/a.ts", additions: 2, deletions: 0 }]);
      expect(c.additions).toBe(2);
    });

    it("rifiuta uno sha malformato senza comandi git", async () => {
      const { manager, project, work } = await makeWorkUpstream();
      void work;
      for (const sha of ["--all", "HEAD", "abc", "x; rm -rf /"]) {
        await expect(manager.getCommitWithFiles(project, sha)).rejects.toBeInstanceOf(InvalidShaError);
      }
      expect(existsSync(manager.mirrorDirFor(project))).toBe(false);
    });
  });

  describe("listCommitsBetween (rilasci unici)", () => {
    it("from..to senza merge, dal più recente; il punto di partenza escluso", async () => {
      const { manager, project, work } = await makeWorkUpstream();
      const from = await commitAt(work, { files: { "a.ts": "a\n" }, date: daysAgo(3), message: "base" });
      const one = await commitAt(work, { files: { "b.ts": "b\n" }, date: daysAgo(2), message: "uno" });
      const two = await commitAt(work, { files: { "c.ts": "c\n" }, date: daysAgo(1), message: "due" });
      await git(["push", "origin", "main"], work);
      expect(await manager.listCommitsBetween(project, from, two)).toEqual({ commits: [two, one], subjects: ["due", "uno"], fallback: false });
    });

    it("from assente: i commit che il merge porta (to^1..to), o il solo commit di un push", async () => {
      const { manager, project, work } = await makeWorkUpstream();
      await commitAt(work, { files: { "base.ts": "b\n" }, date: daysAgo(5), message: "base" });
      await git(["switch", "-C", "feature", "main"], work);
      const f1 = await commitAt(work, { files: { "f1.ts": "1\n" }, date: daysAgo(4), message: "f1" });
      const f2 = await commitAt(work, { files: { "f2.ts": "2\n" }, date: daysAgo(3), message: "f2" });
      await git(["switch", "main"], work);
      const merge = await mergeAt(work, "feature", daysAgo(2));
      const after = await commitAt(work, { files: { "d.ts": "d\n" }, date: daysAgo(1), message: "diretto" });
      await git(["push", "origin", "main", "feature"], work);
      expect([...(await manager.listCommitsBetween(project, null, merge)).commits].sort()).toEqual([f1, f2].sort());
      expect(await manager.listCommitsBetween(project, null, after)).toEqual({ commits: [after], subjects: ["diretto"], fallback: false });
    });

    it("from non più nel mirror: ripiego su to^1..to, con fallback=true", async () => {
      const { manager, project, work } = await makeWorkUpstream();
      await commitAt(work, { files: { "a.ts": "a\n" }, date: daysAgo(2), message: "a" });
      const to = await commitAt(work, { files: { "b.ts": "b\n" }, date: daysAgo(1), message: "b" });
      await git(["push", "origin", "main"], work);
      expect(await manager.listCommitsBetween(project, "0123456789abcdef0123456789abcdef01234567", to)).toEqual({ commits: [to], subjects: ["b"], fallback: true });
    });

    it("to non più nel mirror: nessun commit; uno sha malformato non arriva mai a git", async () => {
      const { manager, project, work } = await makeWorkUpstream();
      await commitAt(work, { files: { "a.ts": "a\n" }, date: daysAgo(1), message: "a" });
      await git(["push", "origin", "main"], work);
      expect(await manager.listCommitsBetween(project, null, "0123456789abcdef0123456789abcdef01234567")).toEqual({ commits: [], subjects: [], fallback: true });
      await expect(manager.listCommitsBetween(project, null, "--all")).rejects.toBeInstanceOf(InvalidShaError);
    });
  });

  describe("listDefaultBranchCommitsSince", () => {
    it("Review Focus #1: un branch VECCHIO mergiato oggi compare, coi commit di 20 giorni fa", async () => {
      const { manager, project, work } = await makeWorkUpstream();
      await commitAt(work, { files: { "base.ts": "b\n" }, date: daysAgo(30), message: "base" });
      // Branch staccato 20 giorni fa, mai mergiato fino a oggi.
      await git(["switch", "-C", "old-feature", "main"], work);
      const oldA = await commitAt(work, { files: { "old-a.ts": "a\n" }, date: daysAgo(20), message: "old a" });
      const oldB = await commitAt(work, { files: { "old-b.ts": "b\n" }, date: daysAgo(19), message: "old b" });
      await git(["switch", "main"], work);
      const bookmark = await commitAt(work, { files: { "main1.ts": "m\n" }, date: daysAgo(2), message: "main 1" });
      await git(["push", "origin", "main", "old-feature"], work);
      // Il segnalibro è a `bookmark`: oggi si mergia il branch vecchio + un commit nuovo.
      const fresh = await commitAt(work, { files: { "main2.ts": "m\n" }, date: daysAgo(0), message: "main 2" });
      const merge = await mergeAt(work, "old-feature", daysAgo(0));
      await git(["push", "origin", "main"], work);

      // Finestra di 7 giorni: i commit vecchi sono FUORI finestra, ma entrano per ascendenza.
      const res = await manager.listDefaultBranchCommitsSince(project, bookmark, new Date(NOW - 7 * 86_400_000));
      expect(res.fallback).toBe(false);
      expect(res.headSha).toBe(merge);
      expect([...res.commits].sort()).toEqual([oldA, oldB, fresh].sort());
      // Merge esclusi, segnalibro escluso.
      expect(res.commits).not.toContain(merge);
      expect(res.commits).not.toContain(bookmark);
    });

    it("Review Focus #2: fromSha inesistente nel mirror → ripiego sulla finestra con fallback=true", async () => {
      const { manager, project, work } = await makeWorkUpstream();
      await commitAt(work, { files: { "old.ts": "o\n" }, date: daysAgo(30), message: "vecchio" });
      const recent = await commitAt(work, { files: { "new.ts": "n\n" }, date: daysAgo(1), message: "recente" });
      await git(["push", "origin", "main"], work);

      const res = await manager.listDefaultBranchCommitsSince(
        project,
        "0123456789abcdef0123456789abcdef01234567",
        new Date(NOW - 7 * 86_400_000)
      );
      expect(res).toEqual({ commits: [recent], headSha: recent, fallback: true });
    });

    it("force-push: lo sha vecchio SOPRAVVIVE nel mirror ma non è antenato → finestra, fallback=true", async () => {
      const { manager, project, work } = await makeWorkUpstream();
      await commitAt(work, { files: { "old.ts": "o\n" }, date: daysAgo(30), message: "vecchio" });
      const base = await git(["rev-parse", "HEAD"], work);
      const bookmark = await commitAt(work, { files: { "dropped.ts": "d\n" }, date: daysAgo(20), message: "riscritto" });
      await git(["push", "origin", "main"], work);
      await manager.ensureMirror(project);

      // Riscrittura: si riparte da `base` e si forza il push.
      await git(["reset", "--hard", base], work);
      const recent = await commitAt(work, { files: { "new.ts": "n\n" }, date: daysAgo(1), message: "recente" });
      await git(["push", "--force", "origin", "main"], work);
      await manager.ensureMirror(project);
      // Precondizione del caso: il commit vecchio è ancora nel mirror bare.
      await git(["cat-file", "-e", `${bookmark}^{commit}`], manager.mirrorDirFor(project));

      const res = await manager.listDefaultBranchCommitsSince(project, bookmark, new Date(NOW - 7 * 86_400_000), {
        skipFetch: true,
      });
      expect(res).toEqual({ commits: [recent], headSha: recent, fallback: true });
    });

    it("fromSha null (primo giro): commit della finestra, fallback=false", async () => {
      const { manager, project, work } = await makeWorkUpstream();
      await commitAt(work, { files: { "old.ts": "o\n" }, date: daysAgo(30), message: "vecchio" });
      const recent = await commitAt(work, { files: { "new.ts": "n\n" }, date: daysAgo(1), message: "recente" });
      await git(["push", "origin", "main"], work);

      const res = await manager.listDefaultBranchCommitsSince(project, null, new Date(NOW - 7 * 86_400_000));
      expect(res).toEqual({ commits: [recent], headSha: recent, fallback: false });
    });

    it("fromSha malformato: mai passato a git, trattato come assente (fallback)", async () => {
      const { manager, project, work } = await makeWorkUpstream();
      const recent = await commitAt(work, { files: { "new.ts": "n\n" }, date: daysAgo(1), message: "recente" });
      await git(["push", "origin", "main"], work);
      const res = await manager.listDefaultBranchCommitsSince(project, "--all", new Date(NOW - 7 * 86_400_000));
      expect(res).toEqual({ commits: [recent], headSha: recent, fallback: true });
    });

    it("fromSha uguale alla head: nessun commit", async () => {
      const { manager, project, work } = await makeWorkUpstream();
      const head = await commitAt(work, { files: { "a.ts": "a\n" }, date: daysAgo(1), message: "a" });
      await git(["push", "origin", "main"], work);
      const res = await manager.listDefaultBranchCommitsSince(project, head, new Date(NOW - 7 * 86_400_000));
      expect(res).toEqual({ commits: [], headSha: head, fallback: false });
    });

    it("rifiuta un defaultBranch malevolo senza passarlo a git", async () => {
      const { manager, project } = await makeWorkUpstream();
      await expect(
        manager.listDefaultBranchCommitsSince({ ...project, defaultBranch: "--upload-pack=x" }, null, new Date())
      ).rejects.toBeInstanceOf(InvalidDefaultBranchError);
    });
  });

  describe("ascendenza (rete di D32)", () => {
    it("listAncestorsSince: antenati di uno sha nella finestra, niente merge; isAncestor sì/no", async () => {
      const { manager, project, work } = await makeWorkUpstream();
      await commitAt(work, { files: { "old.ts": "o\n" }, date: daysAgo(30), message: "vecchio" });
      const a = await commitAt(work, { files: { "a.ts": "a\n" }, date: daysAgo(3), message: "a" });
      await git(["switch", "-C", "side", "main"], work);
      const side = await commitAt(work, { files: { "s.ts": "s\n" }, date: daysAgo(2), message: "side" });
      await git(["switch", "main"], work);
      const b = await commitAt(work, { files: { "b.ts": "b\n" }, date: daysAgo(2), message: "b" });
      await git(["push", "origin", "main", "side"], work);
      await manager.ensureMirror(project);

      const ancestors = await manager.listAncestorsSince(project, b, new Date(NOW - 7 * 86_400_000), {
        skipFetch: true,
      });
      expect([...ancestors].sort()).toEqual([a, b].sort());
      expect(ancestors).not.toContain(side);

      expect(await manager.isAncestor(project, a, b, { skipFetch: true })).toBe(true);
      expect(await manager.isAncestor(project, side, b, { skipFetch: true })).toBe(false);
      await expect(manager.isAncestor(project, "--all", b, { skipFetch: true })).rejects.toBeInstanceOf(
        InvalidShaError
      );
    });
  });

  describe("openWorktreeAtSha", () => {
    it("worktree detached allo sha; remove() idempotente lo smonta", async () => {
      const { manager, project, work } = await makeWorkUpstream();
      const a = await commitAt(work, { files: { "a.ts": "a\n" }, date: daysAgo(2), message: "a" });
      await commitAt(work, { files: { "b.ts": "b\n" }, date: daysAgo(1), message: "b" });
      await git(["push", "origin", "main"], work);
      await manager.ensureMirror(project);

      const handle = await manager.openWorktreeAtSha(project, a, { skipFetch: true });
      expect(await git(["rev-parse", "HEAD"], handle.dir)).toBe(a);
      expect(existsSync(join(handle.dir, "a.ts"))).toBe(true);
      expect(existsSync(join(handle.dir, "b.ts"))).toBe(false);
      // Detached: nessun branch.
      await expect(git(["symbolic-ref", "-q", "HEAD"], handle.dir)).rejects.toThrow();

      await handle.remove();
      await handle.remove();
      expect(existsSync(handle.dir)).toBe(false);
      const mirrorDir = manager.mirrorDirFor(project);
      expect(await git(["worktree", "list", "--porcelain"], mirrorDir)).not.toContain(handle.dir);
    });

    it("rifiuta uno sha malformato senza creare nulla", async () => {
      const { manager, project } = await makeWorkUpstream();
      await expect(manager.openWorktreeAtSha(project, "--all")).rejects.toBeInstanceOf(InvalidShaError);
      expect(existsSync(manager.mirrorDirFor(project))).toBe(false);
    });

    it("uno sha sconosciuto: errore git e nessun residuo", async () => {
      const { manager, project, work } = await makeWorkUpstream();
      await commitAt(work, { files: { "a.ts": "a\n" }, date: daysAgo(1), message: "a" });
      await git(["push", "origin", "main"], work);
      await expect(
        manager.openWorktreeAtSha(project, "0123456789abcdef0123456789abcdef01234567")
      ).rejects.toBeInstanceOf(GitCommandError);
      const mirrorDir = manager.mirrorDirFor(project);
      expect(await git(["worktree", "list", "--porcelain"], mirrorDir)).not.toContain("stubwise-wt-");
    });
  });
});

describe("normalizeNumstatPath", () => {
  it("riduce ogni forma di rename al percorso nuovo", () => {
    expect(normalizeNumstatPath("src/a.ts")).toBe("src/a.ts");
    expect(normalizeNumstatPath("old.ts => new.ts")).toBe("new.ts");
    expect(normalizeNumstatPath("src/{old.ts => new.ts}")).toBe("src/new.ts");
    expect(normalizeNumstatPath("{lib => pkg}/x.ts")).toBe("pkg/x.ts");
    expect(normalizeNumstatPath("src/{ => sub}/x.ts")).toBe("src/sub/x.ts");
    expect(normalizeNumstatPath("src/{sub => }/x.ts")).toBe("src/x.ts");
  });
});
