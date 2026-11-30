# InsightLoop: Incident Response & Disaster Recovery Protocol

**Document ID:** `docs/operations/INCIDENT_RESPONSE.md`  
**Date:** 2026-11-24  
**Author:** Staff Site Reliability Engineer & Head of Engineering  
**Status:** Complete  

---

## 1. Incident Classification Matrix

| Severity Level | Definition | Impact Scope | Initial Response Target | Status Update Cadence |
| :--- | :--- | :--- | :--- | :--- |
| **P0: Critical Outage** | Complete system unavailability, security breach, or tenant data compromise. | All tenants / high business risk. | $< 15\text{ minutes}$ | Every 30 minutes |
| **P1: Major Degradation** | Core workflow blocked (e.g. invoice creation or shipment dispatch failing). | Multiple tenants. | $< 30\text{ minutes}$ | Every 1 hour |
| **P2: Minor Impairment** | Non-critical feature failure (e.g. AI query timeout, avatar upload failure). | Single tenant / subset. | $< 4\text{ hours}$ | Every 4 hours |
| **P3: Cosmetic / Low** | Typo, minor visual glitch, or non-blocking edge case. | Low customer impact. | $< 24\text{ hours}$ | Next business day |

---

## 2. On-Call Incident Response Steps

```mermaid
flowchart TD
    Detect["1. Detection & Alert<br/>Health check alert, automated ping, or customer ticket"] --> Triage["2. Triage & Classify<br/>Determine severity (P0-P3) and assign Incident Commander"]
    Triage --> Mitigate["3. Immediate Containment & Mitigation<br/>Rollback deployment, failover DB, or activate maintenance mode"]
    Mitigate --> Investigate["4. Forensic Root Cause Investigation<br/>Inspect Pino structured logs, Atlas profiler, and git commits"]
    Investigate --> Fix["5. Permanent Patch & Verification<br/>Deploy remediated build, execute automated test suites"]
    Fix --> PostMortem["6. Post-Mortem & Blameless RCA<br/>Document failure trigger, lessons learned, and preventive action items"]
```

### 2.1 Immediate Containment Actions
1. **Application Ingress Rollback**:
   - If an outage starts immediately following a release, execute immediate rollback via Vercel (frontend) or Render (backend) following [`docs/deployment/ROLLBACK_PROCEDURE.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/deployment/ROLLBACK_PROCEDURE.md).
2. **Database Point-in-Time Restore**:
   - If data corruption or inadvertent document mutations occurred, restore the MongoDB Atlas cluster to the pre-incident timestamp.
3. **Emergency Secret Revocation**:
   - If `JWT_SECRET` is leaked, update `JWT_SECRET` in Render settings immediately. All existing sessions will invalidate cleanly, forcing re-authentication.

---

## 3. Customer Communication Templates

### P0/P1 Outage Initial Broadcast
> *"We are currently investigating an issue affecting bill generation and inventory updates on InsightLoop. Our engineering team is actively working to resolve the issue. We will provide updates every 30 minutes until full service is restored."*

### Resolution Broadcast
> *"The operational issue affecting bill generation and inventory updates has been fully resolved. All services are operating normally. No order data was lost. We apologize for any inconvenience."*

---

## 4. Blameless Post-Mortem Template

Every P0 or P1 incident mandates an engineering post-mortem document completed within 48 hours:
- **Incident Summary**: Duration, affected services, impact.
- **Root Cause**: Deep technical analysis (5 Whys).
- **Timeline**: Chronological breakdown of events, detection, triage, and mitigation.
- **Action Items**: Preventative measures, new automated test assertions, and monitoring alarms.
