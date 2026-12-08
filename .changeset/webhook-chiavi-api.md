---
"@stubwise/mcp": patch
"@stubwise/claude-plugin": patch
---

Chiavi API e i loro webhook (fette 1 e 3 di «API pubbliche»). Dal catalogo del server arrivano le azioni delle chiavi: `apiKeys.list`, `apiKeys.listForProject`, `apiKeys.get`, `apiKeys.update` e `apiKeys.revoke` (elencare, modificare nome, perimetro, ruoli, tetto e scadenza, revocare). Webhook delle chiavi: le azioni `apiKeys.webhooks`, `apiKeys.webhook`, `apiKeys.updateWebhook`, `apiKeys.deleteWebhook`, `apiKeys.testWebhook`, `apiKeys.webhookDeliveries` e `apiKeys.resendWebhookDelivery` arrivano dal catalogo del server (`find_actions`, `describe_action`, `read_action`, `write_action`): da Claude Code i webhook di una chiave si elencano, si modificano (nome, eventi, acceso o spento), si provano, si eliminano e se ne rinviano le consegne, con gli URL nascosti. Restano solo nell'app, con la riconferma: creare o rigenerare una chiave, creare un webhook, cambiarne l'URL, vederne o rigenerarne il segreto. Le istruzioni del server MCP e la skill lo dicono.
