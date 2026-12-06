import type { Level } from "questie/authoring";
import { hl } from "questie/authoring";
import { BUSYBOX, NS, WEB_IMAGE } from "../samples";

// Objectives: write a pod spec with labels, annotations and a restart policy; add an init container that gates
// the start and read its status; add a native sidecar (restartPolicy: Always) and tell it apart from a plain
// extra container; share files between containers with emptyDir; pick the multi-container pattern for a job.

const POD = `apiVersion: v1
kind: Pod
metadata:
  name: web
  namespace: ${NS}
  labels:
    app: web
  annotations:
    owner: team-shop
spec:
  restartPolicy: Always
  containers:
  - name: web
    image: ${WEB_IMAGE}
    ports:
    - containerPort: 80`;

const INIT = `spec:
  initContainers:
  - name: wait-api
    image: ${BUSYBOX}
    command:
    - sh
    - -c
    - >
      until nslookup
      api.shop.svc.cluster.local;
      do sleep 2; done
  containers:
  - name: web
    image: ${WEB_IMAGE}`;

const SIDECAR = `spec:
  initContainers:
  - name: wait-api
    image: ${BUSYBOX}
    command: [sh, -c, "until nslookup api.shop.svc.cluster.local; do sleep 2; done"]
  - name: log-shipper
    image: ${BUSYBOX}
    restartPolicy: Always
    command: [tail, -F, /logs/access.log]
    volumeMounts:
    - name: logs
      mountPath: /logs
  containers:
  - name: web
    image: ${WEB_IMAGE}
    volumeMounts:
    - name: logs
      mountPath: /var/log/nginx
  volumes:
  - name: logs
    emptyDir: {}`;

const STARTUP = `stateDiagram-v2
  direction LR
  [*] --> wait_api: init 1 runs to completion
  wait_api --> log_shipper: init 2 starts, keeps running
  log_shipper --> web: app containers start
  web --> [*]: on delete, web stops first, then log-shipper`;

const KIND = `k apply -f web.yaml
k get po web -w
k logs web -c wait-api
k create deploy api --image=${WEB_IMAGE}
k expose deploy api --port=80
k logs web -c log-shipper -f`;

const level: Level = {
  id: "02-pods",
  order: 2,
  title: "Pods, init containers and sidecars",
  theory: [
    {
      title: "A pod spec, field by field",
      tip: "Labels are for selecting; annotations are for everything else.",
      sources: [
        { title: "Pods", url: "https://kubernetes.io/docs/concepts/workloads/pods/" },
        { title: "Labels and selectors", url: "https://kubernetes.io/docs/concepts/overview/working-with-objects/labels/" },
      ],
      blocks: [
        { kind: "code", lang: "yaml", src: POD, title: "web.yaml", highlight: hl(POD, "labels:", "annotations:", "restartPolicy") },
        {
          kind: "md",
          text: `- **labels**: key/value pairs that Services, Deployments and NetworkPolicies select on.
- **annotations**: free-form metadata (owners, build info, tool settings). Nothing selects on them.
- **restartPolicy** applies to every container in the pod: \`Always\` (default), \`OnFailure\` or \`Never\`.
- Add or change labels on a live object with \`k label po web tier=front\` (\`--overwrite\` to change one).`,
        },
      ],
    },
    {
      title: "Init containers run first, one at a time",
      tip: "Status `Init:0/1` means the app hasn't started yet: look at the init container's logs.",
      sources: [{ title: "Init containers", url: "https://kubernetes.io/docs/concepts/workloads/pods/init-containers/" }],
      blocks: [
        { kind: "code", lang: "yaml", src: INIT, title: "Wait for the api Service", highlight: hl(INIT, "initContainers:", "until nslookup") },
        {
          kind: "md",
          text: `- Init containers run **in order**, each **to completion**, before any app container starts.
- If one fails, the kubelet retries it under the pod's restartPolicy. The pod shows \`Init:Error\` or \`Init:CrashLoopBackOff\`.
- Read its output with \`k logs web -c wait-api\`.
- Typical uses: wait for a dependency, run a migration, render a config file into a shared volume.`,
        },
      ],
    },
    {
      title: "Native sidecars: init containers that keep running",
      tip: "`restartPolicy: Always` on an init container is what makes it a sidecar.",
      sources: [{ title: "Sidecar containers", url: "https://kubernetes.io/docs/concepts/workloads/pods/sidecar-containers/" }],
      blocks: [
        { kind: "code", lang: "yaml", src: SIDECAR, title: "web with a log shipper", highlight: hl(SIDECAR, "restartPolicy: Always") },
        { kind: "mermaid", src: STARTUP, caption: "Start and stop order" },
        {
          kind: "md",
          text: `Sidecar containers are stable since Kubernetes **1.33** (on by default since 1.29).

| | Native sidecar | Extra container in \`containers\` |
|---|---|---|
| Starts | Before the app containers | At the same time |
| Stops | After the app containers | At the same time |
| In a Job | Doesn't keep the Job from finishing | Keeps the pod running forever |

The next init container waits only until the sidecar has **started** (or its startup probe passes), not until it exits.`,
        },
      ],
    },
    {
      title: "Share files with emptyDir",
      tip: "An emptyDir lives exactly as long as the pod.",
      sources: [{ title: "Volumes: emptyDir", url: "https://kubernetes.io/docs/concepts/storage/volumes/#emptydir" }],
      blocks: [
        { kind: "code", lang: "yaml", src: SIDECAR, title: "One volume, two mount paths", highlight: hl(SIDECAR, "mountPath", "emptyDir") },
        {
          kind: "md",
          text: `- The volume is declared once under \`spec.volumes\`; each container mounts it by **name**, at any path it likes.
- nginx writes to \`/var/log/nginx\`, the shipper reads the same files at \`/logs\`.
- It's created empty when the pod lands on a node, survives container restarts, and is deleted with the pod.
- \`emptyDir: { medium: Memory }\` uses tmpfs, which counts against the container's memory limit.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "02-p-emptydir",
            type: "quiz",
            prompt: "The `web` container crashes and restarts. What happens to the files in its emptyDir?",
            options: ["They are still there", "They are wiped", "They move to the node's /tmp"],
            answer: 0,
          },
        },
      ],
    },
    {
      title: "Multi-container patterns",
      tip: "One main process per pod; helpers only when they share its lifecycle or files.",
      sources: [{ title: "Pods: multi-container", url: "https://kubernetes.io/docs/concepts/workloads/pods/#how-pods-manage-multiple-containers" }],
      blocks: [
        {
          kind: "md",
          text: `Containers in one pod share the network namespace (they reach each other on \`localhost\`) and can share volumes.

| Pattern | What the helper does |
|---|---|
| Init | Prepares something, then exits |
| Sidecar | Adds a feature next to the app (log shipping, cert reload) |
| Ambassador | Proxies the app's outbound calls (\`localhost:6379\` → a remote Redis) |
| Adapter | Converts the app's output to a standard format (metrics, logs) |`,
        },
        {
          kind: "drill",
          pairs: [
            { left: "Init", right: "Prepares, then exits" },
            { left: "Sidecar", right: "Adds a feature next to the app" },
            { left: "Ambassador", right: "Proxies outbound calls" },
            { left: "Adapter", right: "Converts output to a standard format" },
          ],
        },
      ],
    },
    {
      title: "Try it on kind",
      sources: [{ title: "Debug init containers", url: "https://kubernetes.io/docs/tasks/debug/debug-application/debug-init-containers/" }],
      blocks: [
        { kind: "code", lang: "bash", src: KIND, title: "Watch the init container wait" },
        {
          kind: "md",
          text: `Apply the sidecar pod above before the \`api\` Service exists: it sits in \`Init:0/2\`. Create and expose \`api\`, and watch it move to \`Running\` with \`2/2\` containers.`,
        },
      ],
    },
  ],
  challenges: [
    {
      id: "02-init-field",
      type: "quiz",
      prompt: "Which field lists containers that must finish before the app containers start?",
      options: ["`spec.initContainers`", "`spec.containers` with `restartPolicy: Never`", "`spec.ephemeralContainers`", "`spec.preStart`"],
      answer: 0,
      explain: "Init containers run to completion, in order, first. Ephemeral containers are added later for debugging, and `preStart` doesn't exist.",
    },
    {
      id: "02-placement",
      type: "sort",
      prompt: "Where does each container go?",
      buckets: ["`containers`", "`initContainers`", "`initContainers` + `restartPolicy: Always`"],
      items: [
        { text: "The nginx web server", bucket: 0 },
        { text: "The api process", bucket: 0 },
        { text: "Run DB migrations before the app starts", bucket: 1 },
        { text: "Wait until the api Service resolves", bucket: 1 },
        { text: "Ship logs for the pod's whole life, started first", bucket: 2 },
        { text: "A proxy that must be up before the app starts", bucket: 2 },
      ],
      explain: "Run-and-exit helpers are init containers. Helpers that must start first and keep running are native sidecars.",
    },
    {
      id: "02-init-status",
      type: "quiz",
      prompt: "`k get po web` shows `Init:CrashLoopBackOff`. What is happening?",
      options: [
        "An init container keeps failing, so the app containers never start",
        "The app container crashed after its init containers finished",
        "A sidecar crashed and is restarting",
        "The image for the app container can't be pulled",
      ],
      answer: 0,
      explain: "The `Init:` prefix means the pod is still in its init phase. Check `k logs web -c <init-name>`.",
    },
    {
      id: "02-sidecar-cloze",
      type: "cloze",
      prompt: "Make `log-shipper` a native sidecar that reads the shared `logs` volume.",
      lang: "yaml",
      text: `{{1}}:
- name: log-shipper
  image: ${BUSYBOX}
  restartPolicy: {{2}}
  command: [tail, -F, /logs/access.log]
  {{3}}:
  - name: logs
    mountPath: /logs`,
      blanks: [{ answers: ["initContainers"], exact: true }, { answers: ["Always"], exact: true }, { answers: ["volumeMounts"], exact: true }],
    },
    {
      id: "02-sidecar-facts",
      type: "multi",
      prompt: "Which are true for a native sidecar (`restartPolicy: Always` in `initContainers`)?",
      options: [
        "It starts before the app containers",
        "It is stopped after the app containers",
        "It must exit before the next init container starts",
        "It keeps a Job's pod from completing",
      ],
      answers: [0, 1],
      explain: "The next init container only waits for the sidecar to start. Unlike an extra container in `containers`, it doesn't keep a Job running.",
    },
    {
      id: "02-shared-log-bug",
      type: "bug",
      prompt: "Goal: `tail` follows nginx's access log through the shared `logs` volume. Which line is wrong?",
      lang: "yaml",
      lines: [
        "containers:",
        "- name: web",
        `  image: ${WEB_IMAGE}`,
        "  volumeMounts:",
        "  - name: logs",
        "    mountPath: /var/log/nginx",
        "- name: tail",
        `  image: ${BUSYBOX}`,
        "  command: [tail, -F, /var/log/nginx/access.log]",
        "  volumeMounts:",
        "  - name: logs",
        "    mountPath: /logs",
      ],
      answer: 8,
      explain: "Each container sees the volume at its own mount path. In `tail` it's `/logs`, so the file is `/logs/access.log`.",
    },
    {
      id: "02-start-order",
      type: "order",
      prompt: "A pod has init container `wait-api`, then sidecar `log-shipper`, then app container `web`. Order what happens from creation to deletion.",
      steps: [
        "`wait-api` runs to completion",
        "`log-shipper` starts and keeps running",
        "`web` starts",
        "On delete, `web` stops",
        "`log-shipper` stops",
      ],
      explain: "Init containers go in declaration order. Sidecars stay up for the pod's life and stop after the app containers.",
    },
    {
      id: "02-fc-label",
      type: "flashcard",
      prompt: "Change the label `tier` on pod `web` to `back` when it already has a value",
      back: "`k label po web tier=back --overwrite`",
    },
    {
      id: "02-written-sidecar",
      type: "written",
      prompt: `Task: pod \`web\` in \`${NS}\` runs \`${WEB_IMAGE}\`. Add a native sidecar \`log-shipper\` (\`${BUSYBOX}\`) that runs \`tail -F /logs/access.log\` on nginx's logs, through an emptyDir. Give the YAML and the commands.`,
      seconds: 300,
      model: `Pods can't gain containers in place, so: \`k -n ${NS} get po web -o yaml > web.yaml\`, edit, \`k replace --force -f web.yaml\`. Add \`volumes: [{name: logs, emptyDir: {}}]\`; on \`web\`, \`volumeMounts: [{name: logs, mountPath: /var/log/nginx}]\`; and under \`initContainers\`: \`name: log-shipper\`, \`image: ${BUSYBOX}\`, \`restartPolicy: Always\`, \`command: [tail, -F, /logs/access.log]\`, \`volumeMounts: [{name: logs, mountPath: /logs}]\`. Check with \`k -n ${NS} get po web\` (2/2 Running) and \`k -n ${NS} logs web -c log-shipper\`.`,
      keyPoints: [
        "Recreates the pod (replace --force or delete and apply) instead of editing it live",
        "Declares one emptyDir volume and mounts it in both containers (nginx at /var/log/nginx, sidecar at /logs)",
        "Puts log-shipper under initContainers with restartPolicy: Always",
        "Verifies 2/2 Running and reads the sidecar's logs with -c",
      ],
    },
  ],
};

export default level;
