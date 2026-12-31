# Provider reliability and first-use counts

Cloudflare Workers Logs records a structured `byok_outcome` per supported operation. In the dashboard select the deployed Worker, filter on `event = byok_outcome` and group counts by operation, provider preset and result. Keep staging separate. Use UTC windows. For a live aggregate run `npm run monitor:staging` or `npm run monitor:production`. End with Ctrl-C. Log streaming may be sampled. No alert destination is configured.

The service emits only operation, preset (custom for unknown providers), HTTP status, upstream status when available, result, catalog outcome, media kind and elapsed milliseconds. Never log submitted data, URLs, model names, keys, raw errors or content. The platform separately records normal invocation metadata. Use the logged result for diagnostics, not HTTP 200. A successful model list does not imply chat access.

| Signal | Action |
| --- | --- |
| models, empty_catalog or invalid_response | Check response format, truncation and manual model entry. |
| models, upstream_unavailable | Check provider availability and the configured base URL. A 530 may originate upstream. |
| chat or probe, access_denied or quota | Ask the account owner to verify entitlement or balance. Do not automatically resubmit. |
| chat or probe, invalid_response | Inspect a synthetic example of the response format and the provider adapter. |
| video, pending or poll_deferred | Use the saved job to check status. Never submit another generation to recover it. |
| video_status, job_failed | Check provider job history before starting another paid request. |
| activation, first_probe or first_reply | Count distinct milestones within a browser tab. These best-effort counters are not unique users or a linked funnel. |

The same-origin activation endpoint accepts only a bodyless POST with a fixed milestone header. The browser suppresses these counters on analytics opt-out, DNT or GPC. No identifier links the counts. Google receives neither milestone. Successful response counts cannot establish playback, account entitlement or adoption.

## Staging checks

Run `npm test`, `npm run verify:official-env`, `npm run build:official` and `npm audit --audit-level=high`. Inspect the current staging version and use only the staging configuration. Run the browser and discovery suites with `BYOK_CHAT_BASE_URL=https://staging.byok.chat/`. Run `node scripts/check-staging-isolation.mjs` with the official build to check browser HTML for edge injection. Run `node scripts/stabilization-smoke.mjs` to check manual fallback, Google isolation and both first-use counters. The key and video smoke scripts use intercepted provider responses. The provider matrix in `test/stabilization.test.mjs` checks all nine presets with synthetic fixtures. MiniMax and Z.ai use typed model IDs. The canonical OpenRouter model catalog alone permits an omitted key. All chat and generation requests still require a key.

Use an authorized test account and known spend allowance for live probes. Never store the key in test evidence. Verify authentication, discovery or manual entry, selected model probe and a visible reply. For media, verify a single accepted submission, reload recovery, successful retrieval and playback. Record only aggregate outcomes. Stop on an ambiguous job and check its saved status before retrying.
