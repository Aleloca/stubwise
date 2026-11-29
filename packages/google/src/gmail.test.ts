import { describe, expect, it } from "vitest";
import { GoogleApiError, isFatalGoogleError } from "./errors.js";
import {
  extractRawBody,
  extractText,
  attachmentPart,
  getAttachmentBytes,
  getMessageFull,
  getThreadFull,
  getMessageMetadata,
  listAttachments,
  listHistory,
  listMessages,
  modifyThread,
  MAX_TEXT_LENGTH,
  sanitizeEmailHtml,
  TEXT_TRUNCATION_MARKER,
  type GmailPayload,
} from "./gmail.js";
import { b64url, fakeFetch, jsonResponse } from "./test-support.js";

/**
 * Sanificazione dell'HTML di un'email (fase 9, Task 4) — la parte più
 * delicata della fase: allowlist di tag e attributi, MAI una denylist (una
 * denylist si aggira). Scritto PRIMA dell'implementazione (design §4): è
 * la difesa, non un dettaglio da verificare dopo.
 */
describe("sanitizeEmailHtml", () => {
  it("<script> sparisce del tutto, contenuto incluso", () => {
    const out = sanitizeEmailHtml('<p>Ciao</p><script>alert(document.cookie)</script>');
    expect(out).not.toContain("<script");
    expect(out).not.toContain("alert(document.cookie)");
    expect(out).toContain("Ciao");
  });

  it("<img onerror=...> perde l'handler ma tiene l'immagine (src remoto neutralizzato)", () => {
    const out = sanitizeEmailHtml('<img src="https://tracker.example/pixel.gif" onerror="alert(1)">');
    expect(out).not.toContain("onerror");
    expect(out).not.toContain("alert(1)");
    // L'src remoto non deve MAI comparire come src reale (partirebbe da solo).
    expect(out).not.toMatch(/\ssrc="https:\/\/tracker\.example/);
  });

  it('<a href="javascript:...">: lo scheme non passa', () => {
    const out = sanitizeEmailHtml('<a href="javascript:alert(1)">clicca</a>');
    expect(out).not.toContain("javascript:");
  });

  it("<iframe>/<object>/<embed>/<form> spariscono del tutto", () => {
    const out = sanitizeEmailHtml(
      '<iframe src="https://evil.example"></iframe>' +
        '<object data="https://evil.example"></object>' +
        '<embed src="https://evil.example">' +
        '<form action="https://evil.example"><input></form>',
    );
    expect(out).not.toContain("<iframe");
    expect(out).not.toContain("<object");
    expect(out).not.toContain("<embed");
    expect(out).not.toContain("<form");
    expect(out).not.toContain("evil.example");
  });

  it("CSS con expression() nello style non passa", () => {
    const out = sanitizeEmailHtml(
      '<p style="width: expression(alert(1)); color: red;">testo</p>',
    );
    expect(out).not.toContain("expression");
    // Una proprietà innocua nello stesso attributo può restare.
    expect(out).toContain("color");
  });

  it("un <img> remoto: il vero URL non è mai in `src` (nessuna richiesta di rete automatica — pixel di tracciamento)", () => {
    const out = sanitizeEmailHtml('<img src="https://tracker.example/open.gif" alt="">');
    // Il browser non deve poter risolvere il vero URL come `src`.
    expect(out).not.toMatch(/<img[^>]*\ssrc="https:\/\/tracker\.example/);
  });

  it("un <img> con width/height le conserva — senza, il testo salta quando l'immagine carica (fix di review, fase 9)", () => {
    const out = sanitizeEmailHtml('<img src="https://tracker.example/logo.png" alt="Logo" width="120" height="40">');
    expect(out).toContain('width="120"');
    expect(out).toContain('height="40"');
    expect(out).toContain('data-src="https://tracker.example/logo.png"');
  });

  it("gli attributi on* spariscono su QUALUNQUE tag, non solo img (allowlist, non denylist)", () => {
    const out = sanitizeEmailHtml('<p onclick="alert(1)" onmouseover="alert(2)">testo</p>');
    expect(out).not.toContain("onclick");
    expect(out).not.toContain("onmouseover");
  });

  it("formattazione semplice (grassetto, link https, tabella) sopravvive", () => {
    const out = sanitizeEmailHtml(
      '<p><b>Ciao</b>, guarda <a href="https://acme.test/doc">questo</a></p>' +
        "<table><tr><td>A</td></tr></table>",
    );
    expect(out).toContain("<b>Ciao</b>");
    expect(out).toContain('href="https://acme.test/doc"');
    expect(out).toContain("<table>");
  });

  it("un link https guadagna rel=noopener noreferrer (difesa dal reverse tabnabbing)", () => {
    const out = sanitizeEmailHtml('<a href="https://acme.test" target="_blank">apri</a>');
    expect(out).toMatch(/rel="[^"]*noopener[^"]*noreferrer[^"]*"/);
  });

  it("un data: URI su href non passa (non è http/https)", () => {
    const out = sanitizeEmailHtml('<a href="data:text/html,<script>alert(1)</script>">clicca</a>');
    expect(out).not.toContain("data:text/html");
  });

  it('alt="" (immagine decorativa) sopravvive: non è "assente"', () => {
    const out = sanitizeEmailHtml('<img src="https://acme.test/logo.png" alt="">');
    expect(out).toContain('alt=""');
  });

  it("<style> sparisce del tutto: nessun CSS a livello di pagina dall'email", () => {
    const out = sanitizeEmailHtml("<style>body { display: none; }</style><p>Ciao</p>");
    expect(out).not.toContain("<style");
    expect(out).toContain("Ciao");
  });

  it("background/background-image nello style non passano (pixel di tracciamento via CSS)", () => {
    const out = sanitizeEmailHtml(
      '<div style="background-image: url(https://tracker.example/pixel.gif); color: blue;">x</div>',
    );
    expect(out).not.toContain("tracker.example");
    expect(out).not.toContain("background");
    expect(out).toContain("color");
  });

  // ---------------------------------------------------------------------
  // Fix di review (fase 9, Task 5): un revisore ha ESEGUITO 25 payload
  // ostili — maiuscole miste, tabulazioni, entità HTML, `<svg><script>`,
  // `srcdoc`, `formaction`, `xlink:href` — e sono tutti neutralizzati, ma
  // dalla LIBRERIA (`sanitize-html`), non da una regola del repo: senza
  // questi test, un cambio di libreria o di opzioni potrebbe far regredire
  // silenziosamente il comportamento e la suite resterebbe verde. Sei casi
  // fissano le forme offuscate più comuni.
  // ---------------------------------------------------------------------

  it("un tag/attributo in maiuscolo o misto viene trattato come il suo equivalente minuscolo", () => {
    const out = sanitizeEmailHtml('<IMG SRC="https://tracker.example/x.gif" ONERROR="alert(1)">');
    expect(out).not.toContain("ONERROR");
    expect(out).not.toContain("onerror");
    expect(out).not.toContain("alert(1)");
  });

  it('<ScRiPt> in maiuscolo misto sparisce come "<script>"', () => {
    const out = sanitizeEmailHtml("<ScRiPt>alert(document.cookie)</sCrIpT><p>Ciao</p>");
    expect(out.toLowerCase()).not.toContain("<script");
    expect(out).not.toContain("alert(document.cookie)");
    expect(out).toContain("Ciao");
  });

  it("javascript: con maiuscole miste non passa", () => {
    const out = sanitizeEmailHtml('<a href="JaVaScRipT:alert(1)">clicca</a>');
    expect(out.toLowerCase()).not.toContain("javascript:");
  });

  it("javascript: con una tabulazione infilata nello scheme non passa", () => {
    const out = sanitizeEmailHtml('<a href="java\tscript:alert(1)">clicca</a>');
    expect(out).not.toMatch(/href="java\s*script:/i);
  });

  it("javascript: con la 'j' come entità HTML numerica non passa", () => {
    const out = sanitizeEmailHtml('<a href="&#106;avascript:alert(1)">clicca</a>');
    expect(out.toLowerCase()).not.toContain("javascript:");
  });

  it("<svg><script> annidato sparisce: né l'svg (non in allowlist) né lo script sopravvivono", () => {
    const out = sanitizeEmailHtml('<svg><script>alert(1)</script></svg><p>Ciao</p>');
    expect(out).not.toContain("<svg");
    expect(out).not.toContain("<script");
    expect(out).not.toContain("alert(1)");
    expect(out).toContain("Ciao");
  });
});

describe("listHistory", () => {
  it("chiede la history da startHistoryId e raccoglie gli id dei messaggi aggiunti senza duplicati", async () => {
    const { impl, calls } = fakeFetch([
      jsonResponse({
        history: [
          { id: "101", messagesAdded: [{ message: { id: "m1", threadId: "t1" } }, { message: { id: "m2", threadId: "t2" } }] },
          { id: "102", messagesAdded: [{ message: { id: "m1", threadId: "t1" } }] },
          { id: "103", labelsAdded: [{ message: { id: "m9" } }] },
        ],
        historyId: "104",
        nextPageToken: "p2",
      }),
    ]);
    const page = await listHistory({ accessToken: "at", startHistoryId: "100", pageToken: "p1" }, { fetchImpl: impl });
    const call = calls[0];
    expect(call?.url.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/history")).toBe(true);
    expect(call?.headers.authorization).toBe("Bearer at");
    expect(call?.params.get("startHistoryId")).toBe("100");
    expect(call?.params.get("pageToken")).toBe("p1");
    expect(call?.params.getAll("historyTypes")).toEqual(["messageAdded"]);
    expect(page).toEqual({ addedMessageIds: ["m1", "m2"], unreadChanges: [], lastEntryId: "103", historyId: "104", nextPageToken: "p2" });
  });

  it("area 6, F1.3: i cambi dell'etichetta UNREAD (aggiunta e tolta), in ordine; le altre etichette no", async () => {
    const { impl } = fakeFetch([
      jsonResponse({
        history: [
          { id: "201", labelsRemoved: [{ message: { id: "m1" }, labelIds: ["UNREAD"] }] },
          { id: "202", labelsAdded: [{ message: { id: "m2" }, labelIds: ["STARRED"] }] },
          { id: "203", labelsAdded: [{ message: { id: "m1" }, labelIds: ["IMPORTANT", "UNREAD"] }] },
          { id: "204", messagesAdded: [{ message: { id: "m3", labelIds: ["UNREAD", "INBOX"] } }] },
        ],
        historyId: "205",
      }),
    ]);
    const page = await listHistory(
      { accessToken: "at", startHistoryId: "200", historyTypes: ["messageAdded", "labelAdded", "labelRemoved"] },
      { fetchImpl: impl },
    );
    expect(page.addedMessageIds).toEqual(["m3"]);
    // Review della F1 (punto 6): l'id dell'ULTIMA voce letta, il punto sicuro
    // da cui ripartire quando ci si ferma prima della fine.
    expect(page.lastEntryId).toBe("204");
    expect(page.unreadChanges).toEqual([
      { messageId: "m1", unread: false },
      { messageId: "m1", unread: true },
    ]);
  });

  it("404 significa history scaduta: code history_expired, NON fatale (si fa un resync)", async () => {
    const { impl } = fakeFetch([
      jsonResponse({ error: { code: 404, message: "Requested entity was not found.", errors: [{ reason: "notFound" }] } }, { status: 404 }),
    ]);
    const error = await listHistory({ accessToken: "at", startHistoryId: "1" }, { fetchImpl: impl }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GoogleApiError);
    const api = error as GoogleApiError;
    expect(api.status).toBe(404);
    expect(api.code).toBe("history_expired");
    expect(api.reason).toBe("notFound");
    expect(isFatalGoogleError(api)).toBe(false);
  });
});

describe("listMessages", () => {
  it("passa la query e il tetto di risultati, e restituisce i soli id", async () => {
    const { impl, calls } = fakeFetch([
      jsonResponse({ messages: [{ id: "m1", threadId: "t1" }, { id: "m2", threadId: "t2" }], nextPageToken: "n" }),
    ]);
    const page = await listMessages({ accessToken: "at", q: "newer_than:7d -from:me", maxResults: 200 }, { fetchImpl: impl });
    expect(calls[0]?.params.get("q")).toBe("newer_than:7d -from:me");
    expect(calls[0]?.params.get("maxResults")).toBe("200");
    expect(page).toEqual({ messageIds: ["m1", "m2"], nextPageToken: "n" });
  });

  it("una casella senza risultati dà una lista vuota, non un errore", async () => {
    const { impl } = fakeFetch([jsonResponse({ resultSizeEstimate: 0 })]);
    await expect(listMessages({ accessToken: "at" }, { fetchImpl: impl })).resolves.toEqual({
      messageIds: [],
      nextPageToken: null,
    });
  });
});

describe("getMessageMetadata", () => {
  it("chiede format=metadata con gli header che servono al routing e li normalizza in minuscolo", async () => {
    const { impl, calls } = fakeFetch([
      jsonResponse({
        id: "m1",
        threadId: "t1",
        labelIds: ["INBOX", "Label_7"],
        historyId: "555",
        internalDate: "1757246400000",
        snippet: "ciao",
        payload: {
          headers: [
            { name: "From", value: "Ada <ada@acme.test>" },
            { name: "To", value: "team@stubwise.test" },
            { name: "Subject", value: "Contratto" },
          ],
        },
      }),
    ]);
    const message = await getMessageMetadata({ accessToken: "at", id: "m1" }, { fetchImpl: impl });
    expect(calls[0]?.url.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/messages/m1")).toBe(true);
    expect(calls[0]?.params.get("format")).toBe("metadata");
    expect(calls[0]?.params.getAll("metadataHeaders")).toContain("From");
    expect(calls[0]?.params.getAll("metadataHeaders")).toContain("Cc");
    // Fase 6c: gli header della posta automatica sono richiesti nella STESSA
    // chiamata `format=metadata` — nessuna richiesta in più (un'unica
    // chiamata a `fetch`, verificato sotto).
    expect(calls[0]?.params.getAll("metadataHeaders")).toContain("List-Unsubscribe");
    expect(calls[0]?.params.getAll("metadataHeaders")).toContain("List-Id");
    expect(calls[0]?.params.getAll("metadataHeaders")).toContain("Precedence");
    expect(calls[0]?.params.getAll("metadataHeaders")).toContain("Auto-Submitted");
    expect(calls).toHaveLength(1);
    expect(message.id).toBe("m1");
    expect(message.threadId).toBe("t1");
    expect(message.labelIds).toEqual(["INBOX", "Label_7"]);
    expect(message.headers.from).toBe("Ada <ada@acme.test>");
    expect(message.headers.subject).toBe("Contratto");
    expect(message.internalDate?.toISOString()).toBe(new Date(1757246400000).toISOString());
  });
});

describe("getMessageFull", () => {
  it("chiede format=full e restituisce il payload MIME grezzo", async () => {
    const { impl, calls } = fakeFetch([
      jsonResponse({
        id: "m1",
        threadId: "t1",
        labelIds: [],
        internalDate: "0",
        payload: { mimeType: "text/plain", body: { data: b64url("ciao") } },
      }),
    ]);
    const message = await getMessageFull({ accessToken: "at", id: "m1" }, { fetchImpl: impl });
    expect(calls[0]?.params.get("format")).toBe("full");
    expect(message.payload?.mimeType).toBe("text/plain");
    expect(extractText(message.payload!)).toBe("ciao");
  });
});

describe("getThreadFull («la posta si legge per conversazione» §2, Task 6)", () => {
  it("un thread da tre messaggi: una sola chiamata, tutti e tre normalizzati come gli altri", async () => {
    const { impl, calls } = fakeFetch([
      jsonResponse({
        id: "t1",
        messages: [
          {
            id: "m1",
            threadId: "t1",
            labelIds: ["INBOX"],
            internalDate: "1757246400000",
            payload: {
              mimeType: "text/plain",
              body: { data: b64url("Prima email") },
              headers: [
                { name: "From", value: "Ada <ada@acme.test>" },
                { name: "Subject", value: "Contratto" },
              ],
            },
          },
          {
            id: "m2",
            threadId: "t1",
            labelIds: ["INBOX"],
            internalDate: "1757250000000",
            payload: { mimeType: "text/plain", body: { data: b64url("Risposta") }, headers: [] },
          },
          {
            id: "m3",
            threadId: "t1",
            labelIds: [],
            internalDate: "1757253600000",
            payload: { mimeType: "text/plain", body: { data: b64url("Ultima") }, headers: [] },
          },
        ],
      }),
    ]);

    const thread = await getThreadFull({ accessToken: "at", id: "t1" }, { fetchImpl: impl });

    // UNA chiamata per tutto il thread: è la ragione per cui questa funzione
    // esiste invece di N `messages.get full`.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/threads/t1")).toBe(true);
    expect(calls[0]?.params.get("format")).toBe("full");
    expect(calls[0]?.headers.authorization).toBe("Bearer at");

    expect(thread.id).toBe("t1");
    expect(thread.messages.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
    // Normalizzati dallo STESSO `toMessage` delle sorelle: header in
    // minuscolo, `internalDate` come Date, payload intatto.
    expect(thread.messages[0]?.headers.subject).toBe("Contratto");
    expect(thread.messages[0]?.headers.from).toBe("Ada <ada@acme.test>");
    expect(thread.messages[0]?.internalDate?.toISOString()).toBe(new Date(1757246400000).toISOString());
    expect(extractText(thread.messages[2]!.payload!)).toBe("Ultima");
  });

  it("l'ordine è quello di Gmail e NON viene riordinato per data", async () => {
    // A valle «si classifica l'ultimo messaggio del thread» è ben definito
    // solo se qui l'ordine resta quello che Gmail manda. Le date sono
    // DECRESCENTI apposta: se un domani qualcuno ordinasse per
    // `internalDate` «per sicurezza», questo test se ne accorge.
    const { impl } = fakeFetch([
      jsonResponse({
        id: "t1",
        messages: [
          { id: "primo", threadId: "t1", internalDate: "1757253600000" },
          { id: "secondo", threadId: "t1", internalDate: "1757250000000" },
          { id: "terzo", threadId: "t1", internalDate: "1757246400000" },
        ],
      }),
    ]);
    const thread = await getThreadFull({ accessToken: "at", id: "t1" }, { fetchImpl: impl });
    expect(thread.messages.map((m) => m.id)).toEqual(["primo", "secondo", "terzo"]);
  });

  it("un thread SENZA messaggi (tutti cancellati fra la list e la get): lista vuota, non un errore di parsing", async () => {
    const { impl } = fakeFetch([jsonResponse({ id: "t1" })]);
    const thread = await getThreadFull({ accessToken: "at", id: "t1" }, { fetchImpl: impl });
    expect(thread.messages).toEqual([]);
  });

  it("thread inesistente: GoogleApiError 404, come le sorelle", async () => {
    const { impl } = fakeFetch([
      jsonResponse(
        { error: { code: 404, message: "Requested entity was not found.", errors: [{ reason: "notFound" }] } },
        { status: 404 },
      ),
    ]);
    const error = await getThreadFull({ accessToken: "at", id: "assente" }, { fetchImpl: impl }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(GoogleApiError);
    expect((error as GoogleApiError).status).toBe(404);
    expect((error as GoogleApiError).reason).toBe("notFound");
  });
});

describe("extractText", () => {
  it("preferisce text/plain quando il multipart ha sia plain sia html", () => {
    const payload: GmailPayload = {
      mimeType: "multipart/alternative",
      parts: [
        { mimeType: "text/plain", body: { data: b64url("Versione testo") } },
        { mimeType: "text/html", body: { data: b64url("<p>Versione <b>HTML</b></p>") } },
      ],
    };
    expect(extractText(payload)).toBe("Versione testo");
  });

  it("scende nel multipart/mixed e ignora gli allegati", () => {
    const payload: GmailPayload = {
      mimeType: "multipart/mixed",
      parts: [
        {
          mimeType: "multipart/alternative",
          parts: [
            { mimeType: "text/plain", body: { data: b64url("Corpo utile") } },
            { mimeType: "text/html", body: { data: b64url("<p>Corpo utile</p>") } },
          ],
        },
        { mimeType: "application/pdf", filename: "contratto.pdf", body: { attachmentId: "a1", size: 1000 } },
        { mimeType: "text/plain", filename: "note.txt", body: { data: b64url("ALLEGATO DA IGNORARE") } },
      ],
    };
    const text = extractText(payload);
    expect(text).toBe("Corpo utile");
    expect(text).not.toContain("ALLEGATO");
  });

  it("converte l'HTML in testo quando manca il text/plain: via <style>, via <blockquote>, entità decodificate", () => {
    const html = [
      "<html><head><style>.x { color: red }</style></head><body>",
      "<p>Ciao Ada &amp; Bob,</p>",
      "<p>confermiamo per il 12 marzo &mdash; ore 10&nbsp;&lt;CET&gt;.</p>",
      "<blockquote>Il 5 marzo Bob ha scritto: possiamo spostare?</blockquote>",
      "<script>alert('no')</script>",
      "</body></html>",
    ].join("");
    const text = extractText({ mimeType: "text/html", body: { data: b64url(html) } });
    expect(text).toContain("Ciao Ada & Bob,");
    expect(text).toContain("confermiamo per il 12 marzo — ore 10 <CET>.");
    expect(text).not.toContain("color: red");
    expect(text).not.toContain("alert");
    expect(text).not.toContain("possiamo spostare?");
    expect(text).not.toContain("<p>");
    expect(text).not.toContain("&amp;");
  });

  it("taglia la citazione inglese «On … wrote:» e tutto ciò che segue", () => {
    const body = [
      "Va bene per me.",
      "",
      "On Mon, Sep 7, 2026 at 10:00 AM Bob <bob@acme.test> wrote:",
      "> Possiamo confermare?",
      "> Grazie",
    ].join("\n");
    expect(extractText({ mimeType: "text/plain", body: { data: b64url(body) } })).toBe("Va bene per me.");
  });

  it("taglia la citazione italiana «Il … ha scritto:» anche quando è spezzata su due righe", () => {
    const body = [
      "Confermo la data.",
      "",
      "Il giorno lun 7 set 2026 alle ore 10:00 Bob <bob@acme.test> ha",
      "scritto:",
      "> Possiamo confermare?",
    ].join("\n");
    expect(extractText({ mimeType: "text/plain", body: { data: b64url(body) } })).toBe("Confermo la data.");
  });

  it("taglia la citazione di Outlook («Da: … Inviato: …»), con la riga di separazione", () => {
    const body = [
      "Confermo la modifica.",
      "________________________________",
      "Da: Ufficio IT <it@acme.test>",
      "Inviato: martedì 28 luglio 2026 12:11",
      "A: Bob <bob@acme.test>",
      "Oggetto: Re: APP 4.0",
      "",
      "La mail precedente",
    ].join("\n");
    expect(extractText({ mimeType: "text/plain", body: { data: b64url(body) } })).toBe("Confermo la modifica.");
  });

  it("taglia la citazione a TABELLA (etichette senza due punti)", () => {
    const body = [
      "Ho mandato l'invito.",
      "",
      'Da "Bob" bob@acme.test',
      "",
      "A ada@acme.test",
      "",
      "Data Tue, 29 Sep 2026 12:21:16 +0200",
      "",
      "Oggetto Re: Integrazione software",
      "",
      "La mail precedente",
    ].join("\n");
    expect(extractText({ mimeType: "text/plain", body: { data: b64url(body) } })).toBe("Ho mandato l'invito.");
  });

  it("un INOLTRO resta intero: il testo sotto l'intestazione è il contenuto", () => {
    const body = [
      "Vi giro questa",
      "---------- Forwarded message ---------",
      "Da: Sales <sales@acme.test>",
      "Date: lun 14 set 2026 alle ore 10:05",
      "Subject: Fwd: Anomalie sconti",
      "",
      "Il contenuto inoltrato",
    ].join("\n");
    expect(extractText({ mimeType: "text/plain", body: { data: b64url(body) } })).toContain("Il contenuto inoltrato");
  });

  it("taglia la firma dopo il separatore «-- »", () => {
    const body = ["Ci vediamo lunedì.", "", "-- ", "Ada Lovelace", "CTO, Acme", "+39 000 000"].join("\n");
    expect(extractText({ mimeType: "text/plain", body: { data: b64url(body) } })).toBe("Ci vediamo lunedì.");
  });

  it("toglie le righe citate con «>» rimaste in mezzo al testo", () => {
    const body = ["Rispondo sotto.", "> domanda uno", "Sì.", ">> domanda due", "No."].join("\n");
    expect(extractText({ mimeType: "text/plain", body: { data: b64url(body) } })).toBe("Rispondo sotto.\nSì.\nNo.");
  });

  it("tronca oltre il cap e lo dichiara con un marcatore", () => {
    const long = "a".repeat(500);
    const text = extractText({ mimeType: "text/plain", body: { data: b64url(long) } }, { maxLength: 100 });
    expect(text.length).toBe(100);
    expect(text.endsWith(TEXT_TRUNCATION_MARKER)).toBe(true);
    expect(text.startsWith("aaaa")).toBe(true);
  });

  it("il cap di default è quello di text_excerpt (20k)", () => {
    expect(MAX_TEXT_LENGTH).toBe(20_000);
    const text = extractText({ mimeType: "text/plain", body: { data: b64url("b".repeat(MAX_TEXT_LENGTH + 10)) } });
    expect(text.length).toBe(MAX_TEXT_LENGTH);
    expect(text.endsWith(TEXT_TRUNCATION_MARKER)).toBe(true);
  });

  it("un payload senza parti testuali dà stringa vuota", () => {
    expect(extractText({ mimeType: "multipart/mixed", parts: [{ mimeType: "image/png", body: { attachmentId: "a" } }] })).toBe(
      "",
    );
    expect(extractText({})).toBe("");
  });
});

describe("extractRawBody (fase 7b, Task 7)", () => {
  it("NON strippa citazioni/firma, a differenza di extractText — è il punto della rilettura", () => {
    const body = [
      "Confermiamo per il 12 marzo.",
      "--",
      "Ada, Acme Inc.",
      "Il 5 marzo Bob ha scritto: possiamo spostare?",
    ].join("\n");
    const payload: GmailPayload = { mimeType: "text/plain", body: { data: b64url(body) } };
    expect(extractText(payload)).not.toContain("Ada, Acme Inc.");
    const raw = extractRawBody(payload);
    expect(raw.text).toContain("Ada, Acme Inc.");
    expect(raw.text).toContain("possiamo spostare");
  });

  it("plain e html: entrambi tornano, nessuna preferenza (a differenza di extractText)", () => {
    const raw = extractRawBody({
      mimeType: "multipart/alternative",
      parts: [
        { mimeType: "text/plain", body: { data: b64url("Versione testo") } },
        { mimeType: "text/html", body: { data: b64url("<p>Versione HTML</p>") } },
      ],
    });
    expect(raw.text).toBe("Versione testo");
    expect(raw.html).toBe("<p>Versione HTML</p>");
  });

  it("una parte assente è `null`, mai stringa vuota", () => {
    expect(extractRawBody({ mimeType: "text/plain", body: { data: b64url("solo testo") } }).html).toBeNull();
    expect(extractRawBody({})).toEqual({ text: null, html: null });
  });
});

describe("listAttachments (fase 7b, Task 7)", () => {
  it("elenca i nodi con filename, anche annidati, ignorando le parti testuali", () => {
    const attachments = listAttachments({
      mimeType: "multipart/mixed",
      parts: [
        {
          mimeType: "multipart/alternative",
          parts: [{ mimeType: "text/plain", body: { data: b64url("corpo") } }],
        },
        { mimeType: "application/pdf", filename: "contratto.pdf", body: { attachmentId: "a1", size: 1000 } },
        { mimeType: "image/png", filename: "screenshot.png", body: { attachmentId: "a2", size: 500 } },
      ],
    });
    expect(attachments).toEqual([
      { filename: "contratto.pdf", mimeType: "application/pdf" },
      { filename: "screenshot.png", mimeType: "image/png" },
    ]);
  });

  it("nessun allegato → lista vuota, non undefined", () => {
    expect(listAttachments({ mimeType: "text/plain", body: { data: b64url("x") } })).toEqual([]);
    expect(listAttachments({})).toEqual([]);
  });

  it("non scarica nessun byte: attachmentId non richiesto, solo dichiarato", () => {
    const [attachment] = listAttachments({
      mimeType: "application/pdf",
      filename: "grande.pdf",
      body: { attachmentId: "huge", size: 50_000_000 },
    });
    expect(attachment).toEqual({ filename: "grande.pdf", mimeType: "application/pdf" });
  });
});

describe("modifyThread (area 6, F1.3)", () => {
  it("POST su threads/:id/modify col token e le etichette in JSON", async () => {
    const { impl, calls } = fakeFetch([jsonResponse({ id: "t/1", messages: [] })]);
    await modifyThread({ accessToken: "at", id: "t/1", removeLabelIds: ["UNREAD"] }, { fetchImpl: impl });
    const call = calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe("https://gmail.googleapis.com/gmail/v1/users/me/threads/t%2F1/modify");
    expect(call.headers.authorization).toBe("Bearer at");
    expect(call.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(call.body!)).toEqual({ addLabelIds: [], removeLabelIds: ["UNREAD"] });
  });

  it("un rifiuto di Google è un GoogleApiError (403 insufficient scope)", async () => {
    const { impl } = fakeFetch([
      jsonResponse({ error: { code: 403, message: "Insufficient Permission", errors: [{ reason: "insufficientPermissions" }] } }, { status: 403 }),
    ]);
    await expect(modifyThread({ accessToken: "at", id: "t1", addLabelIds: ["UNREAD"] }, { fetchImpl: impl })).rejects.toMatchObject({ status: 403 });
  });
});

describe("allegati: la parte e i byte", () => {
  const payload: GmailPayload = {
    mimeType: "multipart/mixed",
    parts: [
      { mimeType: "text/plain", body: { data: b64url("corpo") } },
      { mimeType: "application/pdf", filename: "a.pdf", body: { attachmentId: "att-a", size: 10 } },
      {
        mimeType: "multipart/related",
        parts: [{ mimeType: "text/plain", filename: "nota.txt", body: { data: b64url("in linea") } }],
      },
    ],
  };

  it("attachmentPart segue l'ordine di listAttachments", () => {
    expect(listAttachments(payload).map((a) => a.filename)).toEqual(["a.pdf", "nota.txt"]);
    expect(attachmentPart(payload, 0)?.filename).toBe("a.pdf");
    expect(attachmentPart(payload, 1)?.filename).toBe("nota.txt");
    expect(attachmentPart(payload, 2)).toBeNull();
    expect(attachmentPart(payload, -1)).toBeNull();
  });

  it("i byte in linea non chiamano Google", async () => {
    const { impl, calls } = fakeFetch([]);
    const bytes = await getAttachmentBytes({ accessToken: "at", messageId: "m1", part: attachmentPart(payload, 1)! }, { fetchImpl: impl });
    expect(bytes.toString("utf8")).toBe("in linea");
    expect(calls).toHaveLength(0);
  });

  it("con attachmentId li chiede a messages.attachments.get", async () => {
    const { impl, calls } = fakeFetch([jsonResponse({ size: 3, data: Buffer.from([1, 2, 3]).toString("base64url") })]);
    const bytes = await getAttachmentBytes({ accessToken: "at", messageId: "m1", part: attachmentPart(payload, 0)! }, { fetchImpl: impl });
    expect([...bytes]).toEqual([1, 2, 3]);
    expect(calls[0]?.url.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/messages/m1/attachments/att-a")).toBe(true);
    expect(calls[0]?.headers.authorization).toBe("Bearer at");
  });
});
