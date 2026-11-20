#!/usr/bin/env node
/**
 * Validazione della tabella CORPI_NORMATIVI contro l'API Normattiva reale.
 *
 * La tabella (codice redazionale + dataGU + allegato per ~55 codici e testi
 * unici) è cablata nel sorgente ed è il punto che "marcisce in silenzio": se
 * Normattiva cambia un codice o la struttura degli allegati, nome_codice
 * smette di funzionare senza che nessun test locale lo veda.
 *
 * Questo script interroga il server BUILDATO via MCP (black-box): chiede
 * l'elenco a corpi_normativi e per ogni voce recupera l'intestazione +
 * art. 1 con dettaglio_atto(nome_codice=...). PASS se torna un articolo.
 *
 * Per ogni voce controlla anche il testo per data (data_vigenza): chiede l'art.
 * 1 al 1900-01-01, prima di ogni atto della tabella, così la versione di oggi
 * non comprende la data e il server deve comporre la URN dell'atto e chiederla
 * a dettaglio-atto-urn. Atteso: «non era ancora in vigore». Se invece esce
 * l'avviso, il testo per data non funziona per quella voce (WARN: il testo di
 * oggi resta corretto, ma una richiesta storica avrà solo l'avviso).
 *
 * Pensato per l'esecuzione SETTIMANALE in CI (2 chiamate al tool per corpo,
 * ~3 richieste a Normattiva: art. 1 di oggi, art. 1 al 1900 e la sua URN;
 * sequenziale e con pausa: gentile con l'API pubblica).
 *
 * Uso: npm run build && npm run valida-corpi
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const PAUSA_MS = 500;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["build/index.js"],
    stderr: "ignore",
    // Ambiente completo al server figlio (serve dietro proxy, cfr. smoke.mjs).
    env: { ...process.env },
  });
  const client = new Client({ name: "valida-corpi", version: "1.0.0" });
  await client.connect(transport);

  const lista = await client.callTool({ name: "corpi_normativi", arguments: {} });
  const testoLista = (lista.content ?? []).map((c) => c.text ?? "").join("\n");
  // Righe della tabella markdown: "| <nome> | <atto> | <alias> |"
  const nomi = testoLista
    .split("\n")
    .filter((l) => l.startsWith("| ") && !l.startsWith("| nome_codice") && !l.startsWith("|---"))
    .map((l) => l.split("|")[1]?.trim())
    .filter(Boolean);

  if (nomi.length < 30) {
    console.error(`FAIL: elenco corpi sospettosamente corto (${nomi.length} voci). Output:\n${testoLista.slice(0, 400)}`);
    process.exit(1);
  }
  console.log(`Corpi normativi da validare: ${nomi.length}\n`);

  const falliti = [];
  const avvisi = [];
  const senzaStorico = [];
  for (const nome of nomi) {
    await sleep(PAUSA_MS);
    try {
      const res = await client.callTool({ name: "dettaglio_atto", arguments: { nome_codice: nome } });
      const testo = (res.content ?? []).map((c) => c.text ?? "").join("\n");
      if (res.isError === true) {
        falliti.push([nome, testo.slice(0, 120)]);
        console.log(`❌ ${nome}`);
      } else if (/\*\*Art/.test(testo)) {
        console.log(`✅ ${nome}`);
      } else {
        // Risposta valida ma senza articolo (es. testo consolidato assente):
        // non è una rottura della mappa, ma va tenuto d'occhio.
        avvisi.push([nome, testo.slice(0, 120)]);
        console.log(`⚠️  ${nome} (nessun articolo nel default)`);
      }
    } catch (e) {
      falliti.push([nome, String(e).slice(0, 120)]);
      console.log(`❌ ${nome} — ${String(e).slice(0, 80)}`);
    }
    // Testo per data: la URN composta dal server deve individuare l'atto.
    await sleep(PAUSA_MS);
    try {
      const res = await client.callTool({ name: "dettaglio_atto", arguments: { nome_codice: nome, articolo: 1, data_vigenza: "1900-01-01" } });
      const testo = (res.content ?? []).map((c) => c.text ?? "").join("\n");
      if (res.isError !== true && testo.includes("non era ancora in vigore")) {
        console.log(`   ✅ testo per data (URN riconosciuta)`);
      } else {
        const motivo = /non è riuscito \((.*?)\)\./.exec(testo)?.[1] ?? testo.slice(0, 120);
        senzaStorico.push([nome, motivo]);
        console.log(`   ⚠️  testo per data non disponibile: ${motivo.replace(/\n/g, " ").slice(0, 120)}`);
      }
    } catch (e) {
      senzaStorico.push([nome, String(e).slice(0, 120)]);
    }
  }

  await client.close();

  console.log(`\nEsito: ${nomi.length - falliti.length - avvisi.length} PASS, ${avvisi.length} WARN, ${falliti.length} FAIL`);
  console.log(`Testo per data: ${nomi.length - senzaStorico.length} su ${nomi.length} voci${senzaStorico.length ? ` (WARN per ${senzaStorico.length})` : ""}`);
  for (const [n, d] of avvisi) console.log(`  WARN ${n}: ${d.replace(/\n/g, " ")}`);
  for (const [n, d] of senzaStorico) console.log(`  WARN testo per data ${n}: ${d.replace(/\n/g, " ")}`);
  for (const [n, d] of falliti) console.log(`  FAIL ${n}: ${d.replace(/\n/g, " ")}`);
  if (falliti.length > 0) process.exit(1);
}

main().catch((e) => {
  console.error("Errore fatale della validazione:", e);
  process.exit(1);
});
