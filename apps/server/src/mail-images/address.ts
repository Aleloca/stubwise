// Le immagini delle email passano dal nostro server (design
// `docs/plans/2026-11-28-proxy-immagini-posta-design.md`, §3). Gli URL e gli
// indirizzi che il proxy non chiede MAI stanno dal 7 dic 2026 in
// `@stubwise/notifications` (`net/public-address.ts`), condivisi coi webhook in
// uscita (fetta 3 di «API pubbliche»): qui i nomi di prima, per il proxy e i
// suoi test.
export { checkPublicHttpsUrl as checkImageUrl, isBlockedAddress, type PublicUrlCheck as ImageUrlCheck } from "@stubwise/notifications";
