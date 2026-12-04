import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderRoute } from "../../../test/renderRoute";
import { setAppClientForTests } from "./client";
import { DEPT_ID, installFakeServer, me, ME_ID, PROJECT_ID, serverProject } from "./fakeServer";

// La pagina Drive a cartelle sulla build app vera, davanti a un server finto
// (review della fetta 1 di clienti e cartelle del Drive, 5 dic 2026).
vi.mock("@backend/api", async () => await import("./index"));

const FOLDER = "abababab-0000-4000-8000-0000000000ab";
const FILE_IN_FOLDER = "cdcdcdcd-0000-4000-8000-0000000000cd";
const FILE_AT_ROOT = "efefefef-0000-4000-8000-0000000000ef";

const row = (id: string, code: string, name: string, over: Record<string, unknown> = {}) => ({
  id,
  code,
  projectId: PROJECT_ID,
  projectCode: "AUD",
  source: "upload",
  name,
  mime: "application/pdf",
  type: "pdf",
  sizeBytes: 2048,
  addedById: ME_ID,
  addedAt: "2026-11-10T09:00:00.000Z",
  opens90d: 0,
  lastOpenedAt: null,
  summaryLine: null,
  permissions: { delete: true, remove: false, hide: false, retry: false, move: true },
  ...over,
});
const folder = {
  id: FOLDER,
  projectId: PROJECT_ID,
  parentId: null,
  name: "Archivio",
  clientId: null,
  createdById: ME_ID,
  createdAt: "2026-11-01T09:00:00.000Z",
  permissions: { rename: true, move: true, delete: true },
};
const contentsPath = `/api/projects/${PROJECT_ID}/drive/folders/contents`;

let contents: (path: string) => { status?: number; body: unknown };

beforeEach(() => {
  setAppClientForTests(null);
  vi.stubEnv("VITE_STUBWISE_BUILD", "app");
  contents = (path) =>
    path.includes(`folderId=${FOLDER}`)
      ? {
          body: {
            folder,
            path: [{ id: FOLDER, name: "Archivio" }],
            folders: [],
            files: [row(FILE_IN_FOLDER, "AUD-F60", "Vecchio contratto.pdf", { driveFolderId: FOLDER, driveFolderPath: "Archivio" })],
          },
        }
      : { body: { folder: null, path: [], folders: [folder], files: [row(FILE_AT_ROOT, "AUD-F201", "Poco usato.pdf")] } };
  installFakeServer({
    "GET /api/auth/me": { body: me({ projectPermissions: { [PROJECT_ID]: ["drive.upload"] } }) },
    "GET /api/projects": { body: [serverProject({ memberIds: [ME_ID] })] },
    "GET /api/me/follows": { body: { projectIds: [PROJECT_ID] } },
    "GET /api/people": { body: [{ id: ME_ID, name: "Ada", initials: "AD", departmentIds: [DEPT_ID], email: "ada@example.com" }] },
    "GET /api/departments": { body: [{ id: DEPT_ID, name: "General", colorToken: "--dept-1", isDefault: true }] },
    "GET /api/inbox": { body: { items: [], nextCursor: null } },
    // L'elenco piatto del server è troncato (i primi 200 per uso): qui NON ha né il
    // file della cartella né quello sciolto della radice.
    [`GET /api/projects/${PROJECT_ID}/drive/files`]: { body: { items: [] } },
    [`GET ${contentsPath}`]: (req) => contents(req.path),
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  setAppClientForTests(null);
});

describe("il Drive a cartelle nella build app", () => {
  it("la vista a cartelle legge il contenuto della cartella, non l'elenco piatto troncato", async () => {
    renderRoute(`/p/AUD/drive?dir=${FOLDER}`);
    await waitFor(() => expect(document.querySelector('[data-drive-row="AUD-F60"]')).not.toBeNull());
    expect(screen.queryByText("This folder is empty.")).toBeNull();
  });

  it("una cartella con più di 500 file lo dice: si usa la ricerca per gli altri", async () => {
    const original = contents;
    contents = (path) => {
      const out = original(path) as { body: Record<string, unknown> };
      return path.includes(`folderId=${FOLDER}`) ? { body: { ...out.body, truncated: true } } : out;
    };
    renderRoute(`/p/AUD/drive?dir=${FOLDER}`);
    expect(await screen.findByText("Shown the first 500 files: use search to find the others.")).toBeInTheDocument();
  });

  it("alla radice i caricati sciolti vengono dal contenuto della radice", async () => {
    renderRoute("/p/AUD/drive");
    await waitFor(() => expect(document.querySelector('[data-drive-row="AUD-F201"]')).not.toBeNull());
    expect(document.querySelector(`[data-drive-folder-row="${FOLDER}"]`)).not.toBeNull();
  });

  it("alla radice, mentre il contenuto carica, il caricamento: mai l'elenco piatto coi file delle cartelle", async () => {
    installFakeServer({
      "GET /api/auth/me": { body: me({ projectPermissions: { [PROJECT_ID]: ["drive.upload"] } }) },
      "GET /api/projects": { body: [serverProject({ memberIds: [ME_ID] })] },
      "GET /api/me/follows": { body: { projectIds: [PROJECT_ID] } },
      "GET /api/inbox": { body: { items: [], nextCursor: null } },
      // L'elenco piatto ha il file che sta nella cartella; il contenuto non arriva.
      [`GET /api/projects/${PROJECT_ID}/drive/files`]: {
        body: { items: [row(FILE_IN_FOLDER, "AUD-F60", "Vecchio contratto.pdf", { driveFolderId: FOLDER, driveFolderPath: "Archivio" })] },
      },
      [`GET ${contentsPath}`]: () => new Promise(() => {}) as never,
    });
    renderRoute("/p/AUD/drive");
    await screen.findByRole("heading", { level: 1, name: "Drive" });
    await waitFor(() => expect(document.querySelector("[data-drive-skeleton-row]")).not.toBeNull());
    await new Promise((r) => setTimeout(r, 300));
    expect(document.querySelector('[data-drive-row="AUD-F60"]')).toBeNull();
  });

  it.each([404, 400])("una cartella che non c'è (%i): «Folder not found» col link alla radice, niente «Retry»", async (status) => {
    const original = contents;
    contents = (path) =>
      path.includes("folderId=")
        ? { status, body: { code: status === 404 ? "not_found" : "invalid_query", message: "x" } }
        : original(path);
    renderRoute(`/p/AUD/drive?dir=${FOLDER}`);
    const region = await screen.findByRole("heading", { name: "Folder not found" });
    expect(region).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
    expect(within(region.parentElement!).getByRole("link", { name: "Go to the Drive" })).toBeInTheDocument();
  });
});
