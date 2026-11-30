import { beforeEach, describe, expect, it } from "vitest";
import { resetApi } from "../api";
import { state } from "../store";
import { DEPARTMENTS } from "../seed/departments";
import { CLAUDE_ID, PEOPLE } from "../seed/people";
import { PROJECTS } from "../seed/projects";
import {
  CLAUDE_INSTANCE_PERMISSIONS,
  CLAUDE_PROJECT_PERMISSIONS,
  VIEW_AS_PERSONAS,
  can,
  canInDepartment,
  grantProjectRole,
  resetViewerGrants,
  viewerFor,
  type Permission,
} from "../viewer";
import {
  ALL_PROJECT_PERMISSIONS,
  INSTANCE_SET,
  accessState,
  effectivePermissions,
  isMember,
  roleIdOf,
  seatsIn,
  seedAccessState,
  writeAccess,
} from "./index";
import {
  PARITY_CAN,
  PARITY_DEPARTMENT_HOME,
  PARITY_DEPARTMENT_IDS,
  PARITY_PERMISSIONS,
  PARITY_PROJECT_IDS,
} from "./parity.fixture";

beforeEach(() => resetApi());

const hexToBits = (hex: string, n: number): boolean[] =>
  [...hex]
    .flatMap((d) => parseInt(d, 16).toString(2).padStart(4, "0").split(""))
    .slice(0, n)
    .map((b) => b === "1");

/**
 * Le sole differenze ammesse fra la `can()` di prima e quella di adesso, una
 * per una col motivo. Il permesso di reparto di Development (`support.manage`)
 * potrebbe aggiungerne, ma non ne aggiunge: i membri di Development sono
 * Developer o Project Lead in ogni progetto dove sono membri, e quel permesso
 * l'avevano già dal ruolo. Il test sotto «fonti» lo verifica.
 */
const ALLOWED_DIFFERENCES: readonly {
  personId: string;
  permission: string;
  projectId: string | null;
  reason: string;
}[] = [
  {
    // Workspace (27 nov 2026): Nicola vede ORT, SPZ, LNT e BSC da Viewer della
    // workspace «Clienti storici», e Viewer dà `project.usage.view`. È il bit
    // «in almeno un progetto»; sui progetti del fixture non cambia niente.
    personId: "p-nicola",
    permission: "project.usage.view",
    projectId: null,
    reason: "Viewer dalla workspace «Clienti storici», su progetti nati dopo il fixture",
  },
];

/**
 * Le persone che hanno perso TUTTI i permessi rispetto al fixture, col
 * motivo: per loro ogni differenza ammessa è una perdita (prima sì, adesso
 * no), mai un guadagno.
 */
const ALLOWED_LOSSES: Readonly<Record<string, string>> = {
  "p-simone":
    "disattivato nel seme: una persona disattivata non ha permessi effettivi (Task 5); il fixture è di prima, quando li conservava per la parità",
};

/**
 * Le appartenenze nate dopo il fixture in un progetto che il fixture copre
 * (`persona|progetto`), col motivo: il fixture non si rigenera (ruling del
 * controller (pre-flight), P1), quindi quella coppia non si confronta.
 */
const MEMBERS_AFTER_FIXTURE: Readonly<Record<string, string>> = {
  "p-davide|prj-acq":
    "area 10b: Davide (reparto Support) entra in ACQ per rispondere ai clienti nelle scene del supporto",
};

/**
 * I permessi persi dopo il fixture per una DECISIONE, col motivo: solo
 * perdite (prima sì, adesso no), di chi è indicato (`anyone`: di chiunque li
 * avesse dal preset). Il fixture non si rigenera, quindi la decisione si
 * scrive qui, una volta, invece che in un'eccezione nel ciclo.
 */
const LOST_AFTER_FIXTURE: Readonly<Record<string, { who: string; reason: string }>> = {
  // `support.reply` era nel suo insieme fisso; `support.manage` no: Claude non
  // ha mai un `*.manage` (`claudeForbidden`), non apre richieste né segna conversazioni.
  "support.manage": {
    who: CLAUDE_ID,
    reason: "area 8, F3: `support.reply` → `support.manage`, un permesso di gestione",
  },
  // F4a-1 = a (0180): `monitor.view` esce dal preset `User`; i server si vedono
  // dagli ambienti dei propri progetti. Il prototipo non lo legge per i server.
  "monitor.view": {
    who: "anyone",
    reason: "area 8, F4a-1: `monitor.view` fuori dal preset `User`",
  },
  // 29 nov 2026: le regole d'ammissione della posta non esistono più, e il
  // permesso di vederle con loro (la classificazione nuova è l'unica).
  "mail_admission.view": {
    who: "anyone",
    reason: "29 nov 2026: niente più ammissione della posta",
  },
};

/** Chi guadagna `support.manage` dal reparto perché il seme lo fa Contributor (`persona|progetto`). */
const GAINS_FROM_DEPARTMENT = new Set(["p-laura|prj-lnt"]);

describe("parità con la can() delle aree 2–8 (fixture generato prima del cambio)", () => {
  it("il fixture copre ogni persona del seme, Claude compreso, e ogni progetto", () => {
    expect(Object.keys(PARITY_CAN).sort()).toEqual(PEOPLE.map((p) => p.id).sort());
    expect(PARITY_CAN[CLAUDE_ID]).toBeDefined();
    // Il fixture è di prima del 9a e non si rigenera: RNC, l'archiviato del 9c
    // (P7), è nato dopo. I suoi permessi li prova `projectSettings.test.ts`.
    // Stessa cosa per ORT, SPZ, LNT e BSC, i quattro inattivi del 10b (ruling
    // del controller (pre-flight), P1): il fixture non si rigenera, e un
    // progetto nuovo sfugge al confronto di parità.
    // E per VRD (area 11a, ruling del controller (pre-flight), P9): il progetto
    // senza repository del Prodotto, aggiunto dopo la generazione del fixture.
    const afterFixture = new Set(["prj-rnc", "prj-ort", "prj-spz", "prj-lnt", "prj-bsc", "prj-vrd"]);
    expect(PARITY_PROJECT_IDS).toEqual(
      PROJECTS.filter((p) => !afterFixture.has(p.id)).map((p) => p.id),
    );
    expect(PARITY_DEPARTMENT_IDS).toEqual(DEPARTMENTS.map((d) => d.id));
  });

  it("can() = fixture per ogni persona × permesso × progetto, salvo le differenze elencate", () => {
    const projects: (string | undefined)[] = [undefined, ...PARITY_PROJECT_IDS];
    const found: string[] = [];
    for (const [personId, rows] of Object.entries(PARITY_CAN)) {
      const viewer = viewerFor(personId);
      for (const perm of PARITY_PERMISSIONS) {
        const before = hexToBits(rows[perm]!, projects.length);
        projects.forEach((projectId, i) => {
          // Area 7, F4: `automations.manage` d'istanza (il bit «nessun progetto»)
          // è diventato `automations.general.manage`; quello di progetto resta.
          const now =
            perm === "automations.manage" && projectId === undefined
              ? can(viewer, "automations.general.manage")
              : can(viewer, perm as Permission, projectId);
          if (ALLOWED_LOSSES[personId]) {
            // Nessun permesso, ovunque: ogni differenza è una perdita.
            expect(now, `${personId} ${perm} ${projectId ?? "-"}`).toBe(false);
            return;
          }
          if (now === before[i]) return;
          const lost = LOST_AFTER_FIXTURE[perm];
          if (lost && (lost.who === "anyone" || lost.who === personId) && before[i] && !now)
            return;
          // Solo i guadagni: una persona aggiunta a un progetto non perde permessi.
          if (MEMBERS_AFTER_FIXTURE[`${personId}|${projectId}`] && !before[i] && now) return;
          const allowed = ALLOWED_DIFFERENCES.some(
            (d) =>
              d.personId === personId &&
              d.permission === perm &&
              d.projectId === (projectId ?? null),
          );
          if (allowed && projectId) {
            // Dove è ammessa, la differenza viene dal reparto.
            expect(effectivePermissions(personId, projectId).get(perm)).toContainEqual(
              expect.objectContaining({ kind: "department" }),
            );
          }
          if (!allowed)
            found.push(`${personId} ${perm} ${projectId ?? "-"}: ${before[i]} → ${now}`);
        });
      }
    }
    expect(found).toEqual([]);
  });

  it("canInDepartment = fixture, per ogni persona e reparto", () => {
    for (const [personId, bits] of Object.entries(PARITY_DEPARTMENT_HOME)) {
      PARITY_DEPARTMENT_IDS.forEach((departmentId, i) => {
        expect(
          canInDepartment(viewerFor(personId), "department.home.manage", departmentId),
          `${personId} ${departmentId}`,
        ).toBe(!ALLOWED_LOSSES[personId] && bits[i] === "1");
      });
    }
  });
});

describe("le fonti dei permessi", () => {
  it("Marco su ACQ ha `servers.operate` da una concessione personale", () => {
    const sources = effectivePermissions("p-marco", "prj-acq").get("servers.operate");
    expect(sources).toEqual([expect.objectContaining({ kind: "grant", grantedById: "p-roberta" })]);
    // Il resto viene dal ruolo Developer.
    expect(effectivePermissions("p-marco", "prj-acq").get("runs.start")).toEqual([
      { kind: "role", roleId: roleIdOf("developer") },
    ]);
  });

  it("Roberta ha `full_admin` su tutto: ogni permesso d'istanza e di progetto, membro o no", () => {
    const instance = effectivePermissions("p-roberta");
    for (const p of INSTANCE_SET) {
      expect(instance.get(p), p).toContainEqual({ kind: "full_admin" });
    }
    for (const project of PROJECTS) {
      const map = effectivePermissions("p-roberta", project.id);
      for (const p of ALL_PROJECT_PERMISSIONS) {
        expect(map.get(p), `${p} ${project.code}`).toContainEqual({ kind: "full_admin" });
      }
    }
  });

  it("Development porta `support.manage`, con fonte il reparto, dove i suoi membri sono già membri", () => {
    const dev = accessState().departments.find((d) => d.departmentId === "dep-development")!;
    expect(dev.projectPermissions).toEqual(["support.manage"]);
    for (const personId of dev.memberIds) {
      for (const project of PROJECTS) {
        const sources = effectivePermissions(personId, project.id).get("support.manage") ?? [];
        const fromDept = sources.some((s) => s.kind === "department");
        // Simone, disattivato, non ha permessi effettivi (Task 5).
        // Chi è disattivato lo dice lo stato del seme, non una seconda lista scritta qui.
        const active = seedAccessState().people.some(
          (p) => p.personId === personId && p.status === "active",
        );
        expect(fromDept, `${personId} ${project.code}`).toBe(
          active && isMember(personId, project.id),
        );
        // Nessuno lo guadagna: chi lo ha dal reparto lo ha anche dal ruolo. Le
        // sole coppie attese, una per una: Laura è Contributor in LNT (area
        // 10b) e il reparto le dà `support.manage`. È una conseguenza accettata
        // del ruolo scelto per il seme, non un'intenzione.
        if (fromDept && !GAINS_FROM_DEPARTMENT.has(`${personId}|${project.id}`))
          expect(sources.some((s) => s.kind === "role")).toBe(true);
      }
    }
  });

  it("R-E2: `people.activity.view` è derivato (dal ruolo Project Lead), non salvato", () => {
    expect(accessState().grants.some((g) => g.permission === "people.activity.view")).toBe(false);
    expect(effectivePermissions("p-laura").get("people.activity.view")).toEqual([
      { kind: "role", roleId: roleIdOf("project_lead") },
    ]);
    expect(effectivePermissions("p-marco").has("people.activity.view")).toBe(false);
    // Diventare Project Lead lo dà; tornare Developer lo toglie.
    grantProjectRole("p-marco", "prj-stw", "project_lead");
    expect(can(viewerFor("p-marco"), "people.activity.view")).toBe(true);
    grantProjectRole("p-marco", "prj-stw", "developer");
    expect(can(viewerFor("p-marco"), "people.activity.view")).toBe(false);
  });

  it("le generali e il progetto: la concessione d'istanza di Matteo resta (automations.general.manage)", () => {
    expect(effectivePermissions("p-matteo").get("automations.general.manage")).toEqual([
      expect.objectContaining({ kind: "grant" }),
    ]);
    expect(effectivePermissions("p-matteo", "prj-aud").get("automations.manage")).toEqual([
      { kind: "role", roleId: roleIdOf("project_lead") },
    ]);
  });

  it("i preset Admin portano i tre permessi nuovi; nessun preset di progetto ha `servers.operate`", () => {
    const roles = accessState().roles;
    const admin = roles.find((r) => r.key === "admin")!;
    for (const p of ["departments.manage", "instance.status.view", "changelog.view"]) {
      expect(admin.permissions).toContain(p);
      expect(roles.find((r) => r.key === "user")!.permissions).not.toContain(p);
    }
    expect(admin.permissions).toContain("servers.ssh.manage");
    for (const r of roles.filter((x) => x.scope === "project" && x.preset)) {
      expect(r.permissions, r.key).not.toContain("servers.operate");
    }
  });

  it("i due ruoli fatti a mano del seme: Release manager e Auditor", () => {
    const roles = accessState().roles;
    const dev = roles.find((r) => r.key === "developer")!;
    const rm = roles.find((r) => r.name === "Release manager")!;
    expect(rm).toMatchObject({ scope: "project", preset: false });
    expect(rm.permissions.sort()).toEqual([...dev.permissions, "release.merge"].sort());
    expect(roles.find((r) => r.name === "Auditor")).toMatchObject({
      scope: "instance",
      preset: false,
      permissions: ["usage.view", "changelog.view"],
    });
  });
});

describe("Claude, insieme fisso (R-L9, R-L11)", () => {
  const claude = () => viewerFor(CLAUDE_ID);

  it("le due costanti sono quelle di prima: uguali a ciò che la can() di prima gli dava", () => {
    const projects: (string | undefined)[] = [undefined, ...PARITY_PROJECT_IDS];
    const rows = PARITY_CAN[CLAUDE_ID]!;
    const projectBefore = PARITY_PERMISSIONS.filter(
      (p) => !INSTANCE_SET.has(p) && hexToBits(rows[p]!, projects.length)[1],
    );
    const instanceBefore = PARITY_PERMISSIONS.filter(
      (p) => INSTANCE_SET.has(p) && hexToBits(rows[p]!, projects.length)[0],
    );
    expect([...CLAUDE_PROJECT_PERMISSIONS].sort()).toEqual(
      // Un permesso perso «per tutti» e tolto dal codice (`mail_admission.view`) non è più né d'istanza né di progetto.
      projectBefore.filter((p) => LOST_AFTER_FIXTURE[p]?.who !== CLAUDE_ID && LOST_AFTER_FIXTURE[p]?.who !== "anyone").sort(),
    );
    expect([...CLAUDE_INSTANCE_PERMISSIONS].sort()).toEqual(instanceBefore.sort());
  });

  it("cambiare il preset Developer nello stato non cambia `can(claude, …)`", () => {
    const before = PARITY_PERMISSIONS.map((p) => can(claude(), p as Permission, "prj-stw"));
    writeAccess((s) => {
      const dev = s.roles.find((r) => r.key === "developer")!;
      dev.permissions = ["docs.view"];
    });
    // Il preset è cambiato davvero: Marco non avvia più i run…
    expect(can(viewerFor("p-marco"), "runs.start", "prj-stw")).toBe(false);
    // …Claude sì, come prima.
    expect(PARITY_PERMISSIONS.map((p) => can(claude(), p as Permission, "prj-stw"))).toEqual(
      before,
    );
    expect(can(claude(), "runs.start", "prj-stw")).toBe(true);
  });

  it("non ha `departments.manage`, `instance.status.view` né `changelog.view`, nemmeno concessi", () => {
    writeAccess((s) => {
      for (const permission of ["departments.manage", "instance.status.view", "changelog.view"]) {
        s.grants.push({
          personId: CLAUDE_ID,
          projectId: null,
          permission,
          grantedById: null,
          at: "",
        });
      }
    });
    for (const p of ["departments.manage", "instance.status.view", "changelog.view"] as const) {
      expect(can(claude(), p), p).toBe(false);
      expect(CLAUDE_INSTANCE_PERMISSIONS.has(p)).toBe(false);
    }
  });

  it("non ha accessi nello stato: ruoli, appartenenze, reparti, persona", () => {
    const s = accessState();
    expect(s.people.some((p) => p.personId === CLAUDE_ID)).toBe(false);
    expect(s.memberships.some((m) => m.personId === CLAUDE_ID)).toBe(false);
    expect(s.departments.some((d) => d.memberIds.includes(CLAUDE_ID))).toBe(false);
    expect(effectivePermissions(CLAUDE_ID, "prj-stw").size).toBe(0);
    // `grantProjectRole` su Claude non gli dà un'appartenenza (e non lo tocca in `memberIds`).
    const acq = state.projectsById.get("prj-acq")!;
    const members = [...acq.memberIds];
    grantProjectRole(CLAUDE_ID, "prj-acq", "project_lead");
    expect(isMember(CLAUDE_ID, "prj-acq")).toBe(false);
    expect(acq.memberIds).toEqual(members);
  });
});

describe("permesso di reparto", () => {
  it("aggiungere Marco a Sales, con un permesso di reparto, non lo rende membro di nessun progetto nuovo", () => {
    const memberBefore = PROJECTS.map((p) => isMember("p-marco", p.id));
    const memberIdsBefore = state.projects.map((p) => [...p.memberIds]);
    const aud = "prj-aud";
    const mkx = "prj-mkx";
    expect(isMember("p-marco", aud)).toBe(true);
    expect(isMember("p-marco", mkx)).toBe(false);
    expect(can(viewerFor("p-marco"), "drive.history", aud)).toBe(false);

    writeAccess((s) => {
      const sales = s.departments.find((d) => d.departmentId === "dep-sales")!;
      sales.memberIds.push("p-marco");
      sales.projectPermissions.push("drive.history");
    });

    expect(PROJECTS.map((p) => isMember("p-marco", p.id))).toEqual(memberBefore);
    expect(state.projects.map((p) => p.memberIds)).toEqual(memberIdsBefore);
    // Lo ha dove è già membro, dal reparto; dove non lo è, no.
    expect(can(viewerFor("p-marco"), "drive.history", aud)).toBe(true);
    expect(effectivePermissions("p-marco", aud).get("drive.history")).toEqual([
      { kind: "department", departmentId: "dep-sales" },
    ]);
    expect(can(viewerFor("p-marco"), "drive.history", mkx)).toBe(false);
    expect(can(viewerFor("p-marco"), "tickets.view_all", mkx)).toBe(false);
    // Anche nel calcolo unico, non solo nel `Viewer`: «Chi può farlo?» legge da qui.
    expect(effectivePermissions("p-marco", mkx).size).toBe(0);
  });

  it("toglierlo dal reparto toglie il permesso, a lettura", () => {
    writeAccess((s) => {
      const sales = s.departments.find((d) => d.departmentId === "dep-sales")!;
      sales.memberIds.push("p-marco");
      sales.projectPermissions.push("drive.history");
    });
    const viewer = viewerFor("p-marco");
    expect(can(viewer, "drive.history", "prj-aud")).toBe(true);
    writeAccess((s) => {
      const sales = s.departments.find((d) => d.departmentId === "dep-sales")!;
      sales.memberIds = sales.memberIds.filter((id) => id !== "p-marco");
    });
    // Lo stesso `Viewer` di prima: si aggiorna da solo.
    expect(can(viewer, "drive.history", "prj-aud")).toBe(false);
    expect(viewer.projectPermissions["prj-aud"]).not.toContain("drive.history");
  });

  it("`department.home.manage` si legge da `homeManagerIds`", () => {
    expect(canInDepartment(viewerFor("p-marco"), "department.home.manage", "dep-sales")).toBe(
      false,
    );
    writeAccess((s) => {
      s.departments.find((d) => d.departmentId === "dep-sales")!.homeManagerIds.push("p-marco");
    });
    expect(canInDepartment(viewerFor("p-marco"), "department.home.manage", "dep-sales")).toBe(true);
    expect(can(viewerFor("p-marco"), "department.home.manage")).toBe(true);
  });
});

describe("appartenenze e `project.memberIds`", () => {
  it("dare un ruolo su un progetto ne rende membri: `memberIds` segue, il reset lo riporta", () => {
    const aud = state.projectsById.get("prj-aud")!;
    expect(aud.memberIds).not.toContain("p-irene");
    grantProjectRole("p-irene", "prj-aud", "viewer");
    expect(isMember("p-irene", "prj-aud")).toBe(true);
    expect(aud.memberIds).toContain("p-irene");
    expect(can(viewerFor("p-irene"), "tickets.view_all", "prj-aud")).toBe(true);
    resetViewerGrants();
    expect(isMember("p-irene", "prj-aud")).toBe(false);
    expect(aud.memberIds).not.toContain("p-irene");
  });

  it("nel seme, `memberIds` e i posti (appartenenze e workspace) dicono la stessa cosa (Claude a parte)", () => {
    for (const project of state.projects) {
      const humans = project.memberIds.filter((id) => id !== CLAUDE_ID).sort();
      const seats = seatsIn(accessState())
        .filter((m) => m.projectId === project.id)
        .map((m) => m.personId)
        .sort();
      expect(seats, project.code).toEqual(humans);
    }
    // Nicola vede ORT solo dalla workspace: è in `memberIds`, non fra le appartenenze.
    expect(state.projectsById.get("prj-ort")!.memberIds).toContain("p-nicola");
    expect(isMember("p-nicola", "prj-ort")).toBe(false);
  });
});

describe("persone: stato e secondo fattore", () => {
  it("Simone è disattivato da 10 giorni; tutti gli altri sono attivi", () => {
    const people = accessState().people;
    expect(people.find((p) => p.personId === "p-simone")).toMatchObject({
      status: "deactivated",
      deactivatedAt: "2026-10-13T12:00:00Z",
    });
    expect(people.filter((p) => p.status === "deactivated").map((p) => p.personId)).toEqual([
      "p-simone",
    ]);
    // Le sue task aperte restano dove sono.
    const open = state.tasks.filter(
      (t) => t.assigneeId === "p-simone" && state.statusById.get(t.statusId)!.family !== "closed",
    );
    expect(open.length).toBe(2);
  });

  it("tutti hanno il secondo fattore, tranne Sara", () => {
    for (const p of accessState().people) {
      if (p.personId === "p-sara") expect(p.secondFactor).toBeNull();
      else expect(p.secondFactor, p.personId).not.toBeNull();
    }
  });

  it("le persone del «vedi come» restano sei, coi loro `Viewer`", () => {
    expect(VIEW_AS_PERSONAS.map((p) => p.personId)).toEqual([
      "p-giulia",
      "p-marco",
      "p-laura",
      "p-sara",
      "p-matteo",
      "p-roberta",
    ]);
    for (const p of VIEW_AS_PERSONAS) expect(p.viewer).toBe(viewerFor(p.personId));
  });
});

describe("resetApi", () => {
  it("riporta gli accessi al seme, sullo stesso oggetto dello store", () => {
    writeAccess((s) => {
      s.roles.find((r) => r.key === "developer")!.permissions = [];
      s.memberships = [];
      s.grants = [];
      s.people[0]!.status = "deactivated";
    });
    grantProjectRole("p-irene", "prj-aud", "viewer");
    resetApi();
    expect(accessState()).toEqual(seedAccessState());
    expect(state.access).toBe(accessState());
    expect(can(viewerFor("p-marco"), "runs.start", "prj-stw")).toBe(true);
    expect(state.projectsById.get("prj-aud")!.memberIds).not.toContain("p-irene");
  });
});
