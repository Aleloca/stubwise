import { describe, expect, it } from "vitest";
import { quotedScanWorkForTests, splitQuotedHtml, splitQuotedMessage, splitQuotedText } from "./quotedReply";

/**
 * La citazione della mail a cui si risponde, compressa come i «…» di Gmail
 * (1° dic 2026). Fixture ANONIME costruite sulle forme vere, nella forma in cui
 * le vede il lettore: l'HTML è già passato da `sanitizeEmailHtml`, che toglie
 * `class` e `id` (niente `gmail_quote`, `appendonsend`, `divRplyFwdMsg`) e
 * tiene `<blockquote>`, `<hr>` e il testo.
 */

describe("splitQuotedText", () => {
  it("«Il giorno … ha scritto:» e le righe «>»: si comprime dalla riga d'attacco in poi", () => {
    const text = "Va bene, procediamo.\n\nCiao\nAnna\n\nIl giorno lun 3 nov 2026 alle 10:00 Mario Rossi <mario@example.test> ha scritto:\n> Possiamo spostare la consegna?\n> Grazie";
    expect(splitQuotedText(text)).toEqual({
      text: "Va bene, procediamo.\n\nCiao\nAnna",
      quoted: "Il giorno lun 3 nov 2026 alle 10:00 Mario Rossi <mario@example.test> ha scritto:\n> Possiamo spostare la consegna?\n> Grazie",
    });
  });

  it("«On … wrote:» spezzato su due righe, inglese", () => {
    const text = "Sounds good.\n\nOn Mon, Nov 3, 2026 at 10:00 AM Jane Doe <jane@example.test>\nwrote:\n> Can we move the delivery?";
    expect(splitQuotedText(text)).toEqual({
      text: "Sounds good.",
      quoted: "On Mon, Nov 3, 2026 at 10:00 AM Jane Doe <jane@example.test>\nwrote:\n> Can we move the delivery?",
    });
  });

  it("intestazione di Outlook «Da: / Inviato:» (col separatore) e «From: / Sent:»", () => {
    const it_ = "Ricevuto.\n\n________________________________\nDa: Mario Rossi <mario@example.test>\nInviato: lunedì 3 novembre 2026 10:00\nA: Anna Bianchi\nOggetto: Consegna\n\nTesto della mail di prima";
    expect(splitQuotedText(it_).text).toBe("Ricevuto.");
    expect(splitQuotedText(it_).quoted?.startsWith("________________________________\nDa: Mario Rossi")).toBe(true);
    const en = "Thanks!\n\nFrom: Jane Doe <jane@example.test>\nSent: Monday, November 3, 2026 10:00 AM\nTo: John\nSubject: Delivery\n\nPrevious text";
    expect(splitQuotedText(en).text).toBe("Thanks!");
  });

  it("«Original Message», francese e tedesco", () => {
    expect(splitQuotedText("Ok.\n\n-----Original Message-----\nFrom: x\nprima").text).toBe("Ok.");
    expect(splitQuotedText("D'accord.\n\nLe lun. 3 nov. 2026 à 10:00, Jean Dupont <jean@example.test> a écrit :\n> Bonjour").text).toBe("D'accord.");
    expect(splitQuotedText("Gut.\n\nAm Mo., 3. Nov. 2026 um 10:00 Uhr schrieb Hans Muster <hans@example.test>:\n> Hallo").text).toBe("Gut.");
    expect(splitQuotedText("Gut.\n\nVon: Hans Muster\nGesendet: Montag, 3. November 2026\nAn: Anna\n\nalt").text).toBe("Gut.");
  });

  it("le risposte inline del mittente NON si nascondono", () => {
    const text = "Rispondo sotto.\n\nIl giorno lun 3 nov 2026 Mario <mario@example.test> ha scritto:\n> Prima domanda?\nSì, va bene.\n> Seconda domanda?\nNo, la settimana dopo.";
    expect(splitQuotedText(text)).toEqual({ text, quoted: null });
  });

  it("revisione della #180: una risposta scritta SOTTO una sola citazione (bottom-posting) non si nasconde", () => {
    const plain = "Ciao\n> Domanda?\nRisposta: sì";
    expect(splitQuotedText(plain)).toEqual({ text: plain, quoted: null });
    const withAttribution = "Ciao\n\nIl giorno lun 3 nov 2026 alle 10:00 Mario <mario@example.test> ha scritto:\n> Domanda?\n\nRisposta: sì\nAnna";
    expect(splitQuotedText(withAttribution)).toEqual({ text: withAttribution, quoted: null });
  });

  it("una mail che è SOLO citazione, o senza testo nuovo, non si comprime", () => {
    const only = "> solo citazione\n> nient'altro";
    expect(splitQuotedText(only)).toEqual({ text: only, quoted: null });
    const empty = "\n\nIl giorno lun 3 nov 2026 Mario <mario@example.test> ha scritto:\n> prima";
    expect(splitQuotedText(empty)).toEqual({ text: empty, quoted: null });
  });

  it("un'inoltrata: il contenuto inoltrato è il messaggio, non si comprime", () => {
    const fwd = "Ti giro questa.\n\n---------- Messaggio inoltrato ---------\nDa: Mario Rossi <mario@example.test>\nDate: lun 3 nov 2026\nSubject: Consegna\n\nTesto inoltrato";
    expect(splitQuotedText(fwd)).toEqual({ text: fwd, quoted: null });
    const en = "FYI\n\n---------- Forwarded message ---------\nFrom: Jane <jane@example.test>\nDate: Mon\n\nForwarded body";
    expect(splitQuotedText(en).quoted).toBeNull();
  });

  it("revisione della #180: una FRASE che nomina un inoltro non è un'inoltrata; conta solo la riga d'intestazione", () => {
    const text = "Ti ho già girato il messaggio inoltrato ieri.\n\nIl giorno lun 3 nov 2026 alle 10:00 Mario <mario@example.test> ha scritto:\n> Me lo mandi?";
    expect(splitQuotedText(text).text).toBe("Ti ho già girato il messaggio inoltrato ieri.");
    expect(splitQuotedText("See the forwarded message below? No, it's this one.\n\nOn Mon, Nov 3, 2026 at 10:00 Jane <jane@example.test> wrote:\n> ok").quoted).not.toBeNull();
    // La riga d'intestazione vera, anche «Begin forwarded message:», resta un'inoltrata.
    const apple = "FYI\n\nBegin forwarded message:\n\nFrom: Jane <jane@example.test>\nDate: Mon\n\nbody";
    expect(splitQuotedText(apple).quoted).toBeNull();
  });

  it("revisione della #180: la riga d'attacco nomina una data, un'ora o un indirizzo; una frase qualunque no", () => {
    const prose = "Grazie.\n\nOn reflection, this is what I wrote:\n\nIl piano resta quello.";
    expect(splitQuotedText(prose)).toEqual({ text: prose, quoted: null });
    const it_ = "Ok.\n\nIl giorno che ci siamo visti Mario ha scritto:\n\nnote mie";
    expect(splitQuotedText(it_)).toEqual({ text: it_, quoted: null });
    // Con un indirizzo, un'ora o un anno sì.
    expect(splitQuotedText("Ok.\n\nOn Mon, Jane <jane@example.test> wrote:\nprima").quoted).not.toBeNull();
    expect(splitQuotedText("Ok.\n\nIl giorno lun 3 nov alle 10:00 Mario ha scritto:\nprima").quoted).not.toBeNull();
  });

  it("niente marcatori: il testo resta com'è", () => {
    expect(splitQuotedText("Solo testo nuovo.\nSeconda riga.")).toEqual({ text: "Solo testo nuovo.\nSeconda riga.", quoted: null });
  });
});

describe("splitQuotedHtml", () => {
  it("Gmail (gmail_quote dopo la sanificazione: attacco + blockquote): si comprime da «Il giorno … ha scritto:»", () => {
    const html =
      '<div dir="ltr"><div>Va bene, procediamo.</div><div><br></div></div><br><div><div>Il giorno lun 3 nov 2026 alle 10:00 Mario Rossi &lt;<a href="mailto:mario@example.test">mario@example.test</a>&gt; ha scritto:<br></div><blockquote style="color:#555555"><div>Possiamo spostare la consegna?</div></blockquote></div>';
    const out = splitQuotedHtml(html);
    expect(out.quoted).not.toBeNull();
    expect(out.html).toContain("Va bene, procediamo.");
    expect(out.html).not.toContain("ha scritto");
    expect(out.html).not.toContain("Possiamo spostare");
    expect(out.quoted).toContain("ha scritto");
    expect(out.quoted).toContain("Possiamo spostare");
  });

  it("solo <blockquote> (un client senza riga d'attacco)", () => {
    const out = splitQuotedHtml("<p>Ok, grazie.</p><blockquote><p>Testo di prima</p></blockquote>");
    expect(out.html).toBe("<p>Ok, grazie.</p>");
    expect(out.quoted).toBe("<blockquote><p>Testo di prima</p></blockquote>");
  });

  it("Outlook (appendonsend + <hr> + divRplyFwdMsg «Da: … Inviato:», sanificato): si comprime dall'<hr>", () => {
    const html =
      '<div><p>Ricevuto, grazie.</p></div><div></div><hr><div><font face="Calibri"><b>Da:</b> Mario Rossi &lt;mario@example.test&gt;<br><b>Inviato:</b> lunedì 3 novembre 2026 10:00<br><b>A:</b> Anna Bianchi<br><b>Oggetto:</b> Consegna</font><div></div></div><div><p>Testo della mail di prima</p></div>';
    const out = splitQuotedHtml(html);
    expect(out.html).toContain("Ricevuto, grazie.");
    expect(out.html).not.toContain("<hr>");
    expect(out.html).not.toContain("Inviato:");
    expect(out.quoted?.startsWith("<hr>")).toBe(true);
    expect(out.quoted).toContain("Testo della mail di prima");
  });

  it("Outlook in inglese senza <hr> («From: … Sent:» in un div)", () => {
    const out = splitQuotedHtml("<p>Thanks!</p><div><b>From:</b> Jane Doe<br><b>Sent:</b> Monday<br><b>To:</b> John</div><p>Previous text</p>");
    expect(out.html).toBe("<p>Thanks!</p>");
    expect(out.quoted).toContain("Previous text");
  });

  it("le risposte inline dentro la citazione NON si nascondono", () => {
    const html =
      "<p>Rispondo sotto.</p><div><div>Il giorno lun 3 nov 2026 Mario ha scritto:</div><blockquote>Prima domanda?</blockquote><div>Sì, va bene.</div><blockquote>Seconda domanda?</blockquote><div>No.</div></div>";
    expect(splitQuotedHtml(html)).toEqual({ html, quoted: null });
  });

  it("revisione della #180: un solo blockquote seguito da testo proprio (bottom-posting) non si nasconde", () => {
    const html = "<p>Ciao</p><div><div>Il giorno lun 3 nov 2026 alle 10:00 Mario ha scritto:</div><blockquote>Domanda?</blockquote></div><div>Risposta: sì</div>";
    expect(splitQuotedHtml(html)).toEqual({ html, quoted: null });
    const flat = "<p>Ciao</p><blockquote><p>Domanda?</p></blockquote><p>Risposta: sì</p>";
    expect(splitQuotedHtml(flat)).toEqual({ html: flat, quoted: null });
  });

  it("solo citazione, testo nuovo vuoto, inoltrata: non si comprime", () => {
    const only = "<blockquote><p>Solo citazione</p></blockquote>";
    expect(splitQuotedHtml(only)).toEqual({ html: only, quoted: null });
    const empty = "<div><br></div><blockquote><p>Prima</p></blockquote>";
    expect(splitQuotedHtml(empty)).toEqual({ html: empty, quoted: null });
    const fwd =
      "<p>Ti giro questa.</p><div>---------- Forwarded message ---------<br>From: Jane &lt;jane@example.test&gt;<br>Date: Mon</div><div><blockquote>citazione dentro l'inoltrata</blockquote></div>";
    expect(splitQuotedHtml(fwd)).toEqual({ html: fwd, quoted: null });
  });

  it("revisione della #180: una mail lunga si legge in un passaggio lineare (misura il LAVORO, non l'orologio)", () => {
    // Sintetica: profondità modesta (100 livelli), e la LUNGHEZZA che cresce in larghezza:
    // n blocchi in sequenza dentro, poi l'attacco e la citazione.
    const mail = (n: number) =>
      `${"<div>".repeat(100)}${"<div>riga di testo</div>".repeat(n)}${"</div>".repeat(100)}<div>Il giorno lun 3 nov 2026 alle 10:00 Mario ha scritto:</div><blockquote>prima</blockquote>`;
    const out = splitQuotedHtml(mail(2000));
    expect(out.quoted).toContain("prima");
    expect(out.html).not.toContain("ha scritto");
    const visitsN = quotedScanWorkForTests();
    splitQuotedHtml(mail(4000));
    const visits2N = quotedScanWorkForTests();
    // Il doppio dei nodi, circa il doppio del lavoro (quadratico sarebbe ~4 volte), con margine largo.
    expect(visits2N / visitsN).toBeGreaterThan(1.5);
    expect(visits2N / visitsN).toBeLessThan(2.5);
    // E ogni nodo si visita un numero costante di volte (entrata e uscita).
    expect(visits2N).toBeLessThan((4000 * 2 + 100) * 3);
  });

  it("revisione della #180: oltre la profondità massima non si comprime, e non si serializza niente", () => {
    // 600 livelli: più di quanti una mail vera ne abbia; il serializzatore (ricorsivo in happy-dom) non parte.
    const html = `<p>Ok</p>${"<div>".repeat(600)}x${"</div>".repeat(600)}<blockquote>prima</blockquote>`;
    expect(splitQuotedHtml(html)).toEqual({ html, quoted: null });
  });

  it("revisione della #180: oltre il tetto di dimensione non si comprime (testo e HTML)", () => {
    const big = "x".repeat(300 * 1024);
    const html = `<p>${big}</p><blockquote>prima</blockquote>`;
    expect(splitQuotedHtml(html)).toEqual({ html, quoted: null });
    const text = `${big}\n\nIl giorno lun 3 nov 2026 alle 10:00 Mario <mario@example.test> ha scritto:\n> prima`;
    expect(splitQuotedText(text)).toEqual({ text, quoted: null });
  });

  it("revisione della #180: nell'HTML una frase che nomina un inoltro non ferma la compressione", () => {
    const out = splitQuotedHtml("<p>Ti ho girato il messaggio inoltrato ieri.</p><div>Il giorno lun 3 nov 2026 alle 10:00 Mario ha scritto:</div><blockquote>prima</blockquote>");
    expect(out.quoted).toContain("prima");
  });

  it("niente marcatori: l'HTML resta com'è", () => {
    const html = "<p>Solo testo nuovo</p><p>Seconda riga</p>";
    expect(splitQuotedHtml(html)).toEqual({ html, quoted: null });
  });
});

/**
 * Il thread del maintainer in produzione (#180 non comprimeva): fixture
 * ANONIME con le forme esatte osservate sul server (solo la struttura, mai il
 * testo vero). Nel testo semplice la citazione NON ha righe «>»: c'è solo la
 * riga d'attacco; dentro la citazione c'è una catena più vecchia con «Da: /
 * Inviato:». Nell'HTML: Apple Mail/iOS (`blockquote type="cite"`, attributo
 * tolto dalla sanificazione) con l'attacco DENTRO come primo `<p>` e
 * blockquote annidati; Gmail con firma, attacco e blockquote.
 */
const CHAIN = [
  "Prima riga della mail citata.",
  "Seconda riga della mail citata.",
  "",
  "Da: Persona Uno <uno@example.test>",
  "Inviato: lunedì 27 ottobre 2026 09:00",
  "A: Persona Due <due@example.test>",
  "Oggetto: R: Argomento",
  "",
  "Testo della catena più vecchia.",
].join("\n");

describe("le forme del thread in produzione (dicembre 2026)", () => {
  it("testo con la riga d'attacco e SENZA «>»: si comprime dall'attacco fino alla fine, catena compresa", () => {
    const text = `Grazie, procediamo così.\n\nCiao\nNome\n\nIl giorno lun 1 dic 2026 alle ore 10:12 Mario Rossi <mario@example.test> ha scritto:\n\n${CHAIN}`;
    const out = splitQuotedText(text);
    expect(out.text).toBe("Grazie, procediamo così.\n\nCiao\nNome");
    expect(out.quoted?.startsWith("Il giorno lun 1 dic 2026")).toBe(true);
    expect(out.quoted).toContain("Inviato: lunedì 27 ottobre 2026");
  });

  it("l'attacco di Gmail con gli spazi non separabili e spezzato su tre righe", () => {
    const text = `Va bene.\n\nIl giorno lun 1 dic 2026 alle ore 10:12 Mario Rossi <\nmario@example.test> ha\nscritto:\n\n${CHAIN}`;
    const out = splitQuotedText(text);
    expect(out.text).toBe("Va bene.");
    expect(out.quoted).toContain("Testo della catena più vecchia.");
  });

  it("l'attacco su UNA riga con gli spazi non separabili, seguito da una riga vuota", () => {
    const text = `Va bene.\n\nIl\u00a0giorno lun 1 dic 2026 alle ore\u202f10:12 Mario Rossi <mario@example.test> ha\u00a0scritto:\n\n${CHAIN}`;
    expect(splitQuotedText(text).text).toBe("Va bene.");
  });

  it("HTML Apple/iOS: blockquote con l'attacco DENTRO come primo <p> e blockquote annidati: si comprime dal blockquote", () => {
    const html =
      "<div>Grazie, procediamo così.</div><div><br></div><div>Nome</div><blockquote><p>Il giorno 1 dic 2026, alle ore 10:12, Mario Rossi &lt;mario@example.test&gt; ha scritto:</p><div>Prima riga della mail citata.</div><blockquote><div><div>Il giorno lun 27 ott 2026 Persona Uno ha scritto:</div><blockquote><div><b>Da:</b> Persona Uno<br><b>Inviato:</b> lunedì 27 ottobre 2026 09:00<br><b>A:</b> Persona Due</div><div>Testo della catena più vecchia.</div></blockquote></div></blockquote></blockquote>";
    const out = splitQuotedHtml(html);
    expect(out.html).toBe("<div>Grazie, procediamo così.</div><div><br></div><div>Nome</div>");
    expect(out.quoted).toContain("ha scritto:");
    expect(out.quoted).toContain("Testo della catena più vecchia.");
  });

  it("con l'HTML si decide dall'HTML e il testo si taglia alla STESSA riga d'attacco", () => {
    const text = `Grazie.\n\nNome\n--\nFirma\n\nIl giorno lun 1 dic 2026 alle ore 10:12 Mario Rossi <mario@example.test> ha scritto:\n\n${CHAIN}`;
    const html =
      "<div>Grazie.</div><div><br></div><div>Nome</div><div>--</div><div>Firma</div><br><div><div>Il giorno lun 1 dic 2026 alle ore 10:12 Mario Rossi &lt;<a href=\"mailto:mario@example.test\">mario@example.test</a>&gt; ha scritto:<br></div><blockquote><div>Prima riga della mail citata.</div></blockquote></div>";
    const out = splitQuotedMessage(text, html);
    expect(out.html?.quoted).toContain("Prima riga");
    expect(out.text.text).toBe("Grazie.\n\nNome\n--\nFirma");
    expect(out.text.quoted?.startsWith("Il giorno lun 1 dic 2026")).toBe(true);
  });

  it("se l'HTML dice di NON comprimere (una risposta scritta sotto il blockquote), il testo non si comprime", () => {
    const text = "Ciao\n\nIl giorno lun 1 dic 2026 alle ore 10:12 Mario <mario@example.test> ha scritto:\nDomanda?\n\nRisposta sotto.";
    const html = "<div>Ciao</div><div>Il giorno lun 1 dic 2026 alle ore 10:12 Mario ha scritto:</div><blockquote>Domanda?</blockquote><div>Risposta sotto.</div>";
    const out = splitQuotedMessage(text, html);
    expect(out.html?.quoted).toBeNull();
    expect(out.text).toEqual({ text, quoted: null });
  });

  it("senza HTML vale il testo da solo", () => {
    const text = `Ok.\n\nIl giorno lun 1 dic 2026 alle ore 10:12 Mario <mario@example.test> ha scritto:\n${CHAIN}`;
    expect(splitQuotedMessage(text, null).text.text).toBe("Ok.");
  });
});

/**
 * Le righe d'attacco VERE del thread (forma anonima, controllata sul server):
 * il testo ha CRLF su ogni riga; il msg 1 (Gmail) ha l'attacco su DUE righe;
 * il msg 2 ha l'attacco su UNA riga che comincia con «Il» e una data in cifre,
 * non con «Il giorno»; dentro la citazione c'è un secondo attacco con due
 * indirizzi.
 */
const crlf = (s: string) => s.split("\n").join("\r\n");
const INNER = "Il giorno 11 nov 2026 alle ore 10:38 Nome Cognome <uno@example.test> <due@example.test> ha scritto:";

describe("le righe d'attacco vere del thread, con CRLF", () => {
  it("msg 1 (Gmail): attacco su due righe, CRLF", () => {
    const text = crlf(`Testo nuovo del messaggio.\n\nFirma\n\nIl giorno 11 nov 2026 alle ore 10:38 Nome Cognome Altro\nmario@example.test ha scritto:\n\nRiga citata.\n\n${INNER}\nRiga più vecchia.`);
    const out = splitQuotedText(text);
    expect(out.text).toBe("Testo nuovo del messaggio.\n\nFirma");
    expect(out.quoted?.startsWith("Il giorno 11 nov 2026 alle ore 10:38 Nome Cognome Altro")).toBe(true);
    expect(out.quoted).toContain("Riga più vecchia.");
  });

  it("msg 2: attacco su una riga che comincia con «Il» e una data in cifre, CRLF", () => {
    const text = crlf(`Risposta del maintainer.\n\nIl 01/12/2026, 21:30 Nome Cognome <mario@example.test> ha scritto:\n\nRiga citata.\n\n${INNER}\nRiga più vecchia.`);
    const out = splitQuotedText(text);
    expect(out.text).toBe("Risposta del maintainer.");
    expect(out.quoted?.startsWith("Il 01/12/2026, 21:30")).toBe(true);
  });

  it("«Il …» senza data, ora né indirizzo non è un attacco", () => {
    const text = "Ok.\n\nIl capo ha scritto:\n\nnote";
    expect(splitQuotedText(text)).toEqual({ text, quoted: null });
  });

  it("msg 2 con l'HTML: l'attacco nel primo <p> del blockquote decide, e il testo CRLF si taglia alla stessa riga", () => {
    const text = crlf(`Risposta del maintainer.\n\nIl 01/12/2026, 21:30 Nome Cognome <mario@example.test> ha scritto:\n\nRiga citata.\n\n${INNER}\nRiga più vecchia.`);
    const html =
      "<div>Risposta del maintainer.</div><blockquote><p>Il 01/12/2026, 21:30 Nome Cognome &lt;mario@example.test&gt; ha scritto:</p><div>Riga citata.</div><div><div>Il giorno 11 nov 2026 alle ore 10:38 Nome Cognome &lt;uno@example.test&gt; &lt;due@example.test&gt; ha scritto:</div><blockquote><div>Riga più vecchia.</div></blockquote></div></blockquote>";
    const out = splitQuotedMessage(text, html);
    expect(out.html?.html).toBe("<div>Risposta del maintainer.</div>");
    expect(out.html?.quoted).toContain("Riga più vecchia.");
    expect(out.text.text).toBe("Risposta del maintainer.");
    expect(out.text.quoted?.startsWith("Il 01/12/2026, 21:30")).toBe(true);
  });

  it("msg 1 con l'HTML (Gmail, attacco su due righe nel testo): il testo CRLF si taglia alla riga dell'HTML", () => {
    const text = crlf("Testo nuovo del messaggio.\n\nFirma\n\nIl giorno 11 nov 2026 alle ore 10:38 Nome Cognome Altro\nmario@example.test ha scritto:\n\nRiga citata.");
    const html =
      "<div>Testo nuovo del messaggio.</div><div><br></div><div>Firma</div><br><div><div>Il giorno 11 nov 2026 alle ore 10:38 Nome Cognome Altro &lt;<a href=\"mailto:mario@example.test\">mario@example.test</a>&gt; ha scritto:<br></div><blockquote><div>Riga citata.</div></blockquote></div>";
    const out = splitQuotedMessage(text, html);
    expect(out.html?.quoted).toContain("Riga citata.");
    expect(out.text.text).toBe("Testo nuovo del messaggio.\n\nFirma");
  });
});

/**
 * Le firme di Gmail con un `<blockquote>` VUOTO (solo `<br>`) seguito dal logo
 * (dicembre 2026, provato sui corpi di produzione: escono solo lunghezze).
 * Un blockquote senza testo non è una citazione: prima prendeva il posto della
 * citazione vera (risposta non compressa) o nascondeva il logo dietro «···».
 */
const SIGNATURE = '<div>Nome Firma<div><blockquote><br></blockquote><img src="https://example.test/logo.png" alt="logo"></div></div>';

describe("la firma di Gmail con il blockquote vuoto", () => {
  it("risposta con la firma: si comprime dall'attacco, e il testo semplice si taglia alla stessa riga", () => {
    const html = `<div>Grazie, ci sentiamo domani.</div><br>${SIGNATURE}<br><div>Il giorno mer 2 dic 2026 alle ore 08:46 Nome &lt;<a href="mailto:x@y.it">x@y.it</a>&gt; ha scritto:<br></div><blockquote><div>Testo citato.</div><div>Seconda riga citata.</div></blockquote>`;
    const text = "Grazie, ci sentiamo domani.\r\n\r\nNome Firma\r\n\r\nIl giorno mer 2 dic 2026 alle ore 08:46 Nome <\r\nx@y.it> ha scritto:\r\n\r\n> Testo citato.\r\n> Seconda riga citata.\r\n";
    const out = splitQuotedMessage(text, html);
    expect(out.html?.quoted).toContain("Testo citato.");
    expect(out.html?.html).toContain("Grazie, ci sentiamo domani.");
    expect(out.html?.html).toContain("logo.png");
    expect(out.html?.html).not.toContain("ha scritto");
    expect(out.text.text).toBe("Grazie, ci sentiamo domani.\n\nNome Firma");
    expect(out.text.quoted?.startsWith("Il giorno mer 2 dic 2026")).toBe(true);
  });

  it("mail con la sola firma (blockquote vuoto e logo): niente compressione, il logo resta visibile", () => {
    const html = `<div>Ecco il documento.</div><br>${SIGNATURE}`;
    expect(splitQuotedHtml(html)).toEqual({ html, quoted: null });
  });

  it("un blockquote con SOLO un'immagine non conta come citazione (nessun testo): scelta voluta", () => {
    const html = '<div>Ecco la foto.</div><blockquote><img src="https://example.test/foto.png" alt=""></blockquote>';
    expect(splitQuotedHtml(html)).toEqual({ html, quoted: null });
  });
});
