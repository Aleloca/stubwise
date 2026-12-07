---
"@stubwise/mcp": patch
"@stubwise/claude-plugin": patch
---

Webhook delle chiavi API (fetta 3 di «API pubbliche»). Le azioni `apiKeys.webhooks`, `apiKeys.webhook`, `apiKeys.updateWebhook`, `apiKeys.deleteWebhook`, `apiKeys.testWebhook`, `apiKeys.webhookDeliveries` e `apiKeys.resendWebhookDelivery` arrivano dal catalogo del server (`find_actions`, `describe_action`, `read_action`, `write_action`): da Claude Code i webhook di una chiave si elencano, si modificano (nome, eventi, acceso o spento), si provano, si eliminano e se ne rinviano le consegne, con gli URL nascosti. Restano solo nell'app, con la riconferma: creare o rigenerare una chiave, creare un webhook, cambiarne l'URL, vederne o rigenerarne il segreto. Le istruzioni del server MCP e la skill lo dicono.
