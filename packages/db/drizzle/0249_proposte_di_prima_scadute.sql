-- La posta solo con la classificazione nuova, primo rilascio: le proposte DI
-- PRIMA si chiudono SCADUTE (scelta del maintainer, 29 nov 2026; in produzione
-- 197 proposte `mailbox_owner` in `proposed`). Così nessuna card della
-- classificazione di prima resta aperta, e il codice che le decideva o le
-- riclassificava («Sposta su un altro progetto») esce nello stesso rilascio.
--
-- «Scaduta» è la forma che il calendario usa già per le sue condivise:
-- `status = 'ignored'` con `outcome.type = 'expired'`; la `reason` dice da
-- cosa, e la si usa qui sotto per ritrovare le righe chiuse da questa
-- migrazione. Le card si chiudono `handled` (anche le rinviate: tornerebbero).
-- Sicura per il rollback d'immagine: ogni versione conosce `ignored` e una
-- card chiusa. Non si annulla: una proposta scaduta non si riapre.
-- Non toccano: le condivise (`mail_recipients`, `meeting_invitees`), le
-- proposte già decise, e le card del CALENDARIO per casella (le serie), che
-- non stanno in `email_proposals`.

-- 1. Le proposte per casella ancora aperte (classificate o pubblicate).
UPDATE "email_proposals"
   SET "status" = 'ignored',
       "outcome" = '{"type":"expired","reason":"legacy_classification_retired"}'::jsonb,
       "updated_at" = now()
 WHERE "audience" = 'mailbox_owner' AND "status" IN ('classified', 'proposed');
--> statement-breakpoint
-- 2. La loro card nell'inbox del proprietario.
UPDATE "notifications" n
   SET "status" = 'handled', "handled_at" = now(), "snoozed_until" = NULL
  FROM "email_proposals" p
 WHERE n."id" = p."proposal_notification_id"
   AND p."outcome" ->> 'reason' = 'legacy_classification_retired'
   AND n."status" <> 'handled';
--> statement-breakpoint
-- 3. Le copie di chi l'aveva ricevuta PASSATA al progetto.
UPDATE "notifications"
   SET "status" = 'handled', "handled_at" = now(), "snoozed_until" = NULL
 WHERE "kind" = 'google.proposal_handed'
   AND "status" <> 'handled'
   AND "event" ->> 'proposalId' IN (
     SELECT "id"::text FROM "email_proposals" WHERE "outcome" ->> 'reason' = 'legacy_classification_retired'
   );
--> statement-breakpoint
-- 4. Lo SMISTAMENTO di prima («Quale progetto?» per casella): il padre col
--    marcatore `triage`, ancora aperto, e la sua card.
UPDATE "email_messages"
   SET "status" = 'ignored',
       "outcome" = '{"type":"expired","reason":"legacy_classification_retired"}'::jsonb
 WHERE "status" IN ('classified', 'proposed') AND "classification" ->> 'triage' = 'true';
--> statement-breakpoint
UPDATE "notifications" n
   SET "status" = 'handled', "handled_at" = now(), "snoozed_until" = NULL
  FROM "email_messages" m
 WHERE n."id" = m."proposal_notification_id"
   AND m."outcome" ->> 'reason' = 'legacy_classification_retired'
   AND n."status" <> 'handled';
