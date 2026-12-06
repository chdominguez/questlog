import type { Level } from "questie/authoring";
import { hl } from "questie/authoring";
import { NS } from "../samples";

// Objectives: compute how many pods a rolling update may add or remove (maxSurge rounds up, maxUnavailable
// rounds down); update an image, watch the rollout and undo it; choose RollingUpdate or Recreate; run blue/green by
// switching a Service selector; run a canary by replica ratio behind one Service.

const STRATEGY = `spec:
  replicas: 4
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 1
      maxUnavailable: 0`;

const ROLLOUT = `k set image deploy/api \\
  api=ghcr.io/acme/api:2.2.0
k annotate deploy/api \\
  kubernetes.io/change-cause="2.2.0"
k rollout status deploy/api
k rollout history deploy/api
k rollout undo deploy/api
k rollout undo deploy/api \\
  --to-revision=1`;

const ROLLING = `sequenceDiagram
  participant D as Deployment api
  participant O as ReplicaSet 2.1.0
  participant N as ReplicaSet 2.2.0
  D->>N: create, scale up (≤ maxSurge extra)
  N-->>D: new pods Ready
  D->>O: scale down (≥ replicas − maxUnavailable available)
  D->>N: repeat until all pods are 2.2.0`;

const BLUE_GREEN = `apiVersion: v1
kind: Service
metadata:
  name: api
spec:
  selector:
    app: api
    version: blue
  ports:
  - port: 80
    targetPort: 8080`;

const SWITCH = `k patch svc api -p \\
  '{"spec":{"selector":
   {"version":"green"}}}'`;

const CANARY = `# api: 9 replicas
labels: {app: api, track: stable}
# api-canary: 1 replica
labels: {app: api, track: canary}
# Service api
selector: {app: api}`;

const KIND = `k create deploy api --replicas=4 \\
  --image=nginx:1.27
k set image deploy/api nginx=nginx:1.28
k rollout status deploy/api
k rollout history deploy/api
k rollout undo deploy/api
k get rs -l app=api`;

const level: Level = {
  id: "08-rollouts",
  order: 8,
  title: "Rollouts, blue/green and canary",
  theory: [
    {
      title: "A rolling update, step by step",
      tip: "Each template change makes a new ReplicaSet; the old one stays at zero for rollback.",
      sources: [{ title: "Deployments", url: "https://kubernetes.io/docs/concepts/workloads/controllers/deployment/" }],
      blocks: [
        { kind: "mermaid", src: ROLLING, caption: "api 2.1.0 → 2.2.0" },
        {
          kind: "md",
          text: `Only a change to the **pod template** (image, env, resources, labels…) starts a rollout. Scaling doesn't. New pods count as available once their **readiness probe** passes, so a bad probe stalls the rollout instead of breaking traffic.`,
        },
      ],
    },
    {
      title: "maxSurge and maxUnavailable",
      tip: "Surge rounds up, unavailable rounds down: the safe direction both times.",
      sources: [{ title: "Deployments: rolling update", url: "https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#rolling-update-deployment" }],
      blocks: [
        { kind: "code", lang: "yaml", src: STRATEGY, title: "Never below 4 ready pods", highlight: hl(STRATEGY, "maxSurge", "maxUnavailable") },
        {
          kind: "md",
          text: `- **maxSurge**: how many pods above \`replicas\` may exist. **maxUnavailable**: how many below \`replicas\` may be unavailable. Both default to **25%**, and both can be a number or a percentage (not both 0).
- Percentages: surge **rounds up**, unavailable **rounds down**. With 10 replicas and 25%: at most 10 + 3 = **13** pods, at least 10 − 2 = **8** available.
- \`type: Recreate\` kills all old pods before starting new ones: downtime, but never two versions at once.`,
        },
      ],
    },
    {
      title: "Update, watch, undo",
      tip: "`rollout undo` is itself a new rollout, back to the old template.",
      sources: [{ title: "kubectl rollout", url: "https://kubernetes.io/docs/reference/kubectl/generated/kubectl_rollout/" }],
      blocks: [
        { kind: "code", lang: "bash", src: ROLLOUT, title: "deploy/api from 2.1.0 to 2.2.0 and back", highlight: hl(ROLLOUT, "set image", "undo deploy/api \\") },
        {
          kind: "md",
          text: `- \`set image deploy/api api=…\`: \`api\` is the **container** name (\`k create deploy\` names it after the image).
- \`rollout status\` waits until the rollout finishes or fails; \`history\` lists revisions with the \`kubernetes.io/change-cause\` annotation.
- \`undo\` goes back one revision; \`--to-revision=N\` picks one. \`pause\`/\`resume\` batch several edits into one rollout; \`restart\` recreates pods with the same template.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "08-p-rollout",
            type: "match",
            prompt: "Match each command to its effect.",
            pairs: [
              { left: "`rollout status`", right: "Waits for the rollout to finish" },
              { left: "`rollout history`", right: "Lists the revisions" },
              { left: "`rollout undo`", right: "Goes back one revision" },
              { left: "`rollout restart`", right: "New pods, same template" },
            ],
          },
        },
      ],
    },
    {
      title: "Blue/green: switch the selector",
      tip: "Both versions run in full; the Service decides which one gets traffic.",
      sources: [{ title: "Service", url: "https://kubernetes.io/docs/concepts/services-networking/service/" }],
      blocks: [
        { kind: "code", lang: "yaml", src: BLUE_GREEN, title: "Service api sends traffic to blue", highlight: hl(BLUE_GREEN, "version: blue") },
        { kind: "code", lang: "bash", src: SWITCH, title: "Cut over to green", highlight: hl(SWITCH, "green") },
        {
          kind: "md",
          text: `Two Deployments, \`api-blue\` and \`api-green\`, with pod labels \`app: api\` plus \`version: blue\` or \`version: green\`. Patching the selector moves all traffic at once; patching it back is the rollback. The patch merges keys, so \`app: api\` stays.`,
        },
      ],
    },
    {
      title: "Canary: a replica ratio",
      tip: "Traffic split = pod count split, because the Service balances across all matching pods.",
      sources: [{ title: "Managing workloads: canary deployments", url: "https://kubernetes.io/docs/concepts/workloads/management/#canary-deployments" }],
      blocks: [
        { kind: "code", lang: "yaml", src: CANARY, title: "~10% of requests to the canary", highlight: hl(CANARY, "selector") },
        {
          kind: "md",
          text: `- The canary Deployment's pods share the label the Service selects (\`app: api\`) and differ in another (\`track\`).
- Give each Deployment a distinguishing label in its \`spec.selector\` (\`track: stable\` / \`track: canary\`) so neither selects the other's pods. A Deployment's selector can't be changed later, so set it up front.
- Promote by updating the stable Deployment's image, then scale the canary to 0.`,
        },
      ],
    },
    {
      title: "Try it on kind",
      blocks: [
        { kind: "code", lang: "bash", src: KIND, title: "Roll forward, roll back" },
        { kind: "md", text: "`k get rs` shows the old ReplicaSet scaled back up after the undo. Try `--to-revision` with a number from `history`." },
      ],
    },
  ],
  challenges: [
    {
      id: "08-surge-math",
      type: "quiz",
      prompt: "`replicas: 10`, `maxSurge: 25%`, `maxUnavailable: 25%`. During the rollout, what is the most pods that can exist, and the fewest that must be available?",
      options: ["13 and 8", "13 and 7", "12 and 8", "12 and 7"],
      answer: 0,
      explain: "25% of 10 is 2.5. Surge rounds up to 3 (10 + 3 = 13); unavailable rounds down to 2 (10 − 2 = 8).",
    },
    {
      id: "08-update-undo",
      type: "cloze",
      prompt: "Move container `api` of `deploy/api` to 2.2.0, then roll back.",
      lang: "bash",
      text: "k {{1}} image deploy/api api=ghcr.io/acme/api:2.2.0\nk rollout {{2}} deploy/api",
      blanks: [{ answers: ["set"] }, { answers: ["undo"] }],
    },
    {
      id: "08-rolling-order",
      type: "order",
      prompt: "Order what happens in a rolling update.",
      steps: [
        "The pod template changes (e.g. `set image`)",
        "The Deployment creates a new ReplicaSet",
        "The new ReplicaSet scales up within maxSurge",
        "New pods pass their readiness probe",
        "The old ReplicaSet scales down within maxUnavailable",
      ],
      explain: "Old pods only go away once new ones are Ready; that's why a failing readiness probe pauses the rollout instead of causing an outage.",
    },
    {
      id: "08-canary-bug",
      type: "bug",
      prompt: "Service `api` selects `app: api`. This canary Deployment should get about 10% of its traffic. Which line is wrong?",
      lang: "yaml",
      lines: [
        "metadata:",
        "  name: api-canary",
        "spec:",
        "  replicas: 1",
        "  selector:",
        "    matchLabels:",
        "      track: canary",
        "  template:",
        "    metadata:",
        "      labels:",
        "        app: api-canary",
        "        track: canary",
      ],
      answer: 10,
      explain: "The Service only sends traffic to pods labeled `app: api`, so this canary gets none. Pod labels must be `app: api` plus `track: canary`.",
    },
    {
      id: "08-recreate",
      type: "quiz",
      prompt: "The new `api` version migrates the database in a way the old version can't read. Which strategy fits?",
      options: ["`Recreate`", "`RollingUpdate` with `maxSurge: 0`", "`RollingUpdate` with `maxUnavailable: 0`", "A canary with 1 replica"],
      answer: 0,
      explain: "Any RollingUpdate or canary runs old and new pods side by side for a while. Recreate stops all old pods first, at the cost of downtime.",
    },
    {
      id: "08-rollout-subcommands",
      type: "multi",
      prompt: "Which are real `kubectl rollout` subcommands?",
      options: ["`undo`", "`pause`", "`restart`", "`rollback`", "`revert`"],
      answers: [0, 1, 2],
      explain: "The subcommands are history, pause, restart, resume, status and undo. `rollback` is Helm's word.",
    },
    {
      id: "08-blue-green-switch",
      type: "quiz",
      prompt: "`api-blue` and `api-green` both run. Service `api` selects `app: api, version: blue`. What moves all traffic to green at once?",
      options: [
        "Patch the Service selector to `version: green`",
        "Scale `api-blue` to 0",
        "`k set image` on `api-blue` to the green image",
        "Relabel the Service as `version: green`",
      ],
      answer: 0,
      explain: "The Service picks pods by selector. Scaling blue to 0 just leaves the Service with no endpoints; `set image` is a rolling update, not a switch; the Service's own labels don't route anything.",
    },
    {
      id: "08-undo-default",
      type: "multi",
      style: "truefalse",
      prompt: "`k rollout undo deploy/api` with no `--to-revision` goes back to the previous revision.",
      options: ["True", "False"],
      answers: [0],
      explain: "Without a revision it rolls back one step. Run it twice and you are back where you started.",
    },
    {
      id: "08-fc-surge0",
      type: "flashcard",
      prompt: "`maxSurge: 1`, `maxUnavailable: 0` means…",
      back: "One extra pod at a time; never fewer ready pods than `replicas`",
    },
    {
      id: "08-written-canary",
      type: "written",
      prompt: `Task: in \`${NS}\`, Deployment \`api\` (4 replicas, labels \`app: api\`) runs 2.1.0 behind Service \`api\`. Add a canary on \`ghcr.io/acme/api:2.2.0\` that gets about 20% of the Service's traffic without changing the Service. Give your steps and how you check.`,
      seconds: 300,
      model: `Generate it fresh: \`k -n ${NS} create deploy api-canary --image=ghcr.io/acme/api:2.2.0 --replicas=1 --dry-run=client -o yaml > canary.yaml\` (an export of the live \`api\` carries its resourceVersion and status). In both \`spec.selector.matchLabels\` and the template labels, replace \`app: api-canary\` with \`app: api\` plus \`track: canary\`. 4 stable + 1 canary = 20%. Apply, then \`k -n ${NS} get po -l app=api -L track\` shows 5 pods, and \`k -n ${NS} get endpointslices -l kubernetes.io/service-name=api\` lists all 5 IPs.`,
      keyPoints: [
        "Second Deployment with 1 replica and the new image; 4:1 gives about 20%",
        "Canary pod labels keep app: api so the Service selects them",
        "Canary selector has a distinguishing label (track: canary) and matches its template",
        "Verifies the pods and that the Service endpoints include the canary",
      ],
    },
  ],
};

export default level;
