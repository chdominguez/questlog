import type { Level } from "questie/authoring";
import { hl } from "questie/authoring";
import { API_IMAGE, BUSYBOX, NS, WEB_IMAGE } from "../samples";

// Objectives: choose liveness, readiness or startup for a symptom and write the probe; read the logs of the
// right container and of the crashed run; diagnose Pending, ImagePullBackOff, CrashLoopBackOff and OOMKilled
// from status and events; inspect with kubectl top and kubectl debug; spot and fix a removed apiVersion.

const PROBES = `containers:
- name: api
  image: ${API_IMAGE}
  ports:
  - containerPort: 8080
  startupProbe:
    httpGet:
      path: /healthz
      port: 8080
    failureThreshold: 30
    periodSeconds: 10
  livenessProbe:
    httpGet:
      path: /healthz
      port: 8080
  readinessProbe:
    httpGet:
      path: /ready
      port: 8080
    periodSeconds: 5`;

const READY_TCP = `readinessProbe:
  tcpSocket:
    port: 8080`;

const READY_HTTP = `readinessProbe:
  httpGet:
    path: /ready
    port: 8080`;

const LOGS = `k logs web
k logs web -c log-agent
k logs web -c web --previous
k logs -f deploy/api --tail=20
k logs -l app=api --all-containers`;

const TRIAGE = `flowchart TD
  S{Pod status?} -->|Pending| D1[describe: FailedScheduling]
  S -->|ImagePullBackOff| D2[describe: image name, tag, pull secret]
  S -->|CrashLoopBackOff| L[logs --previous + Last State]
  S -->|Running, 0/1 Ready| D3[describe: Readiness probe failed]`;

const EVENTS = `POD=api-5c8f7d9b6-x2kqp
k describe po $POD
k events --for pod/$POD
k get events \\
  --sort-by=.lastTimestamp`;

const OOM = `State:          Waiting
  Reason:       CrashLoopBackOff
Last State:     Terminated
  Reason:       OOMKilled
  Exit Code:    137
Restart Count:  4
Limits:
  memory:  128Mi`;

const DEBUG = `k top no
k top po --sort-by=memory
k top po $POD --containers
k debug -it $POD \\
  --image=${BUSYBOX} --target=api`;

const REMOVED = `$ k apply -f report.yaml
error: resource mapping not found
for name: "report" ...: no matches
for kind "CronJob" in version
"batch/v1beta1"`;

const KIND = `k create deploy bad --image=nginx:1.277
k run crash --image=${BUSYBOX} \\
  -- sh -c "exit 1"
k create deploy big --image=${WEB_IMAGE}
k set resources deploy big \\
  --requests=cpu=64
k get po -w`;

const level: Level = {
  id: "10-observability",
  order: 10,
  title: "Probes, logs and debugging",
  theory: [
    {
      title: "Three probes, three jobs",
      tip: "Liveness restarts the container. Readiness only takes it out of the Service.",
      sources: [
        { title: "Liveness, readiness and startup probes", url: "https://kubernetes.io/docs/concepts/configuration/liveness-readiness-startup-probes/" },
        { title: "Configure probes", url: "https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/" },
      ],
      blocks: [
        { kind: "code", lang: "yaml", src: PROBES, title: "api with all three", highlight: hl(PROBES, "startupProbe", "livenessProbe", "readinessProbe") },
        {
          kind: "md",
          text: `- **startup**: until it succeeds, the other two don't run. Here 30 × 10 s gives the app up to **300 s** to start.
- **liveness**: after \`failureThreshold\` failures in a row (default 3), the kubelet **restarts the container**.
- **readiness**: while it fails, the pod is **removed from the Service's endpoints**. Nothing restarts.
- Defaults: \`periodSeconds: 10\`, \`timeoutSeconds: 1\`, \`failureThreshold: 3\`. Checks: \`httpGet\` (2xx or 3xx passes), \`tcpSocket\`, \`exec\` (exit 0 passes), \`grpc\`.`,
        },
        {
          kind: "drill",
          pairs: [
            { left: "Liveness fails", right: "Container restarted" },
            { left: "Readiness fails", right: "Removed from endpoints" },
            { left: "Startup not yet passed", right: "Other probes held off" },
            { left: "`exec` probe passes", right: "Command exits 0" },
          ],
        },
      ],
    },
    {
      title: "A Ready pod can still be broken",
      tip: "Readiness should ask the question a user's request would ask.",
      sources: [{ title: "Liveness, readiness and startup probes", url: "https://kubernetes.io/docs/concepts/configuration/liveness-readiness-startup-probes/" }],
      blocks: [
        { kind: "code", lang: "yaml", src: READY_TCP, title: "Passes while the app returns 500" },
        { kind: "code", lang: "yaml", src: READY_HTTP, title: "Passes only when it can serve" },
        {
          kind: "md",
          text: `An open port only proves the process is listening. If \`api\` lost its database, it still accepts TCP and answers every request with a 500. Point readiness at an endpoint that checks what the app needs to serve.

Keep **liveness** off those dependencies: if it checks the database, a database outage restarts every \`api\` pod at once and fixes nothing.`,
        },
      ],
    },
    {
      title: "Logs: which container, which run",
      tip: "After a crash, the useful log is the previous run's.",
      sources: [{ title: "kubectl logs", url: "https://kubernetes.io/docs/reference/kubectl/generated/kubectl_logs/" }],
      blocks: [
        { kind: "code", lang: "bash", src: LOGS, title: "Pick the container and the run", highlight: hl(LOGS, "--previous") },
        {
          kind: "md",
          text: `- With several containers, \`-c\` picks one; without it kubectl uses the default (the first) container.
- \`--previous\` shows the run **before the last restart**: that's where a crash's error is. Without it you see the fresh run, often empty.
- \`deploy/api\` reads one of the Deployment's pods. \`-l app=api\` reads every matching pod.`,
        },
      ],
    },
    {
      title: "Status first, then events",
      tip: "The Events section at the bottom of describe usually names the cause.",
      sources: [
        { title: "Debug pods", url: "https://kubernetes.io/docs/tasks/debug/debug-application/debug-pods/" },
        { title: "Container restart policy", url: "https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#restart-policy" },
      ],
      blocks: [
        { kind: "mermaid", src: TRIAGE, caption: "Where to look for each status" },
        { kind: "code", lang: "bash", src: EVENTS, title: "Read the events", highlight: hl(EVENTS, "describe") },
        {
          kind: "md",
          text: `| Status | Usual cause |
|---|---|
| Pending | No node fits: CPU or memory requests, \`nodeSelector\`, taints, or an unbound PVC |
| ErrImagePull, ImagePullBackOff | Wrong image name or tag, or a private registry without \`imagePullSecrets\` |
| CrashLoopBackOff | The container keeps exiting or being killed; the kubelet waits longer each time (10 s, 20 s, 40 s… up to 5 min) |
| Running, 0/1 Ready | The readiness probe fails |`,
        },
        {
          kind: "practice",
          challenge: {
            id: "10-p-pending",
            type: "quiz",
            prompt: "Events say `0/3 nodes are available: 3 Insufficient cpu`. What is wrong?",
            options: ["The pod requests more CPU than any node has free", "The CPU limit is too low", "The image is built for another CPU architecture"],
            answer: 0,
            explain: "The scheduler places pods by their **requests**. Limits don't affect scheduling.",
          },
        },
      ],
    },
    {
      title: "OOMKilled is exit code 137",
      tip: "Memory over the limit kills. CPU over the limit only slows down.",
      sources: [{ title: "Assign memory resources", url: "https://kubernetes.io/docs/tasks/configure-pod-container/assign-memory-resource/" }],
      blocks: [
        { kind: "code", lang: "text", src: OOM, title: "k describe po $POD (excerpt)", highlight: hl(OOM, "OOMKilled", "137") },
        {
          kind: "md",
          text: `- **137** = 128 + 9: the container got SIGKILL. With \`Reason: OOMKilled\`, it used more memory than its limit. Raise the limit or fix the app's memory use.
- **143** = 128 + 15: SIGTERM, a normal stop.
- **1** (or any small code): the app exited with an error. Read \`k logs --previous\`.
- A container over its **CPU** limit is throttled, never killed.`,
        },
      ],
    },
    {
      title: "top and debug",
      tip: "No shell in the image? Bring your own with kubectl debug.",
      sources: [
        { title: "Resource metrics pipeline", url: "https://kubernetes.io/docs/tasks/debug/debug-cluster/resource-metrics-pipeline/" },
        { title: "Debug running pods", url: "https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/" },
      ],
      blocks: [
        { kind: "code", lang: "bash", src: DEBUG, title: "Usage, then a debug shell", highlight: hl(DEBUG, "--target=api") },
        {
          kind: "md",
          text: `- \`k top\` reads the Metrics API, served by **metrics-server**. Without it you get \`error: Metrics API not available\`.
- \`k debug -it <pod> --image=… --target=api\` adds an **ephemeral container** to the running pod that shares \`api\`'s process namespace: \`ps\` shows the app's processes, even when the app image has no shell.
- An ephemeral container can't be removed; it stays in the pod until the pod is deleted.`,
        },
      ],
    },
    {
      title: "Removed APIs fail loudly",
      tip: "Fix the apiVersion, then check that the fields still exist in the new version.",
      sources: [{ title: "Deprecated API migration guide", url: "https://kubernetes.io/docs/reference/using-api/deprecation-guide/" }],
      blocks: [
        { kind: "code", lang: "text", src: REMOVED, title: "An old manifest on a new cluster", highlight: hl(REMOVED, "batch/v1beta1") },
        {
          kind: "md",
          text: `- \`k api-resources | grep -i cronjob\` shows the version the cluster serves: \`batch/v1\`. \`k explain cronjob\` shows it too.
- A **deprecated** version still works but prints \`Warning: … is deprecated in v1.X+, unavailable in v1.Y+\`. A **removed** one fails like above.
- Examples: CronJob \`batch/v1beta1\` (removed in 1.25), Ingress \`networking.k8s.io/v1beta1\` (1.22), HPA \`autoscaling/v2beta2\` (1.26).
- \`kubectl convert\` rewrites manifests, but it's a separate plugin (\`kubectl-convert\`), not part of kubectl.`,
        },
      ],
    },
    {
      title: "Try it on kind",
      sources: [{ title: "metrics-server", url: "https://github.com/kubernetes-sigs/metrics-server" }],
      blocks: [
        { kind: "code", lang: "bash", src: KIND, title: "Break three pods on purpose" },
        {
          kind: "md",
          text: `You get ImagePullBackOff (no such tag), CrashLoopBackOff (exit 1) and Pending (64 CPUs). Run \`describe\` and \`logs --previous\` on each. For \`k top\`, install metrics-server; on kind it also needs the \`--kubelet-insecure-tls\` argument.`,
        },
      ],
    },
  ],
  challenges: [
    {
      id: "10-readiness-fails",
      type: "quiz",
      prompt: "An `api` pod's readiness probe starts failing. What happens?",
      options: [
        "It's removed from the Service's endpoints and keeps running",
        "The kubelet restarts the container",
        "The pod is deleted and rescheduled",
        "Nothing until the liveness probe fails too",
      ],
      answer: 0,
      explain: "Readiness controls traffic only. Restarts come from liveness; deleting and rescheduling is the controller's job when a pod goes away.",
    },
    {
      id: "10-status-sort",
      type: "sort",
      prompt: "Sort each case by what's wrong.",
      buckets: ["Can't be scheduled", "Can't pull the image", "Container keeps restarting"],
      items: [
        { text: "Requests 8 CPUs; nodes have 4", bucket: 0 },
        { text: "PVC stays unbound", bucket: 0 },
        { text: "`nodeSelector: disktype=ssd`, no node has it", bucket: 0 },
        { text: "Image `nginx:1.277`", bucket: 1 },
        { text: "Private registry, no `imagePullSecrets`", bucket: 1 },
        { text: "Exit code 137, OOMKilled", bucket: 2 },
        { text: "App exits 1: missing env var", bucket: 2 },
        { text: "Liveness probe on the wrong port", bucket: 2 },
      ],
      explain: "Scheduling problems show as Pending with FailedScheduling events; pull problems as ErrImagePull or ImagePullBackOff; the rest as CrashLoopBackOff.",
    },
    {
      id: "10-probe-cloze",
      type: "cloze",
      prompt: "`api` can take up to 300 s to start. Make readiness call `/ready`, and hold liveness off until the app is up.",
      lang: "yaml",
      text: `readinessProbe:
  {{1}}:
    path: /ready
    port: 8080
{{2}}:
  httpGet:
    path: /healthz
    port: 8080
  failureThreshold: {{3}}
  periodSeconds: 10`,
      blanks: [{ answers: ["httpGet"] }, { answers: ["startupProbe"] }, { answers: ["30"] }],
    },
    {
      id: "10-liveness-bug",
      type: "bug",
      prompt: "`api` listens on 8080 and serves `/healthz`. It restarts every ~30 s with `Liveness probe failed: … connection refused`. Which line is wrong?",
      lang: "yaml",
      lines: [
        "- name: api",
        `  image: ${API_IMAGE}`,
        "  ports:",
        "  - containerPort: 8080",
        "  livenessProbe:",
        "    httpGet:",
        "      path: /healthz",
        "      port: 80",
      ],
      answer: 7,
      explain: "The probe calls port 80, where nothing listens, so it fails 3 times in a row and the kubelet restarts a healthy app. `port: 8080` fixes it.",
    },
    {
      id: "10-oom-fix",
      type: "quiz",
      prompt: "`describe` shows `Last State: Terminated, Reason: OOMKilled, Exit Code: 137` and a 128Mi memory limit. What's the fix?",
      options: [
        "Raise the memory limit, or cut the app's memory use",
        "Raise the CPU limit",
        "Add a liveness probe",
        "Set `restartPolicy: Never`",
      ],
      answer: 0,
      explain: "The kernel killed the container for passing its memory limit. CPU limits throttle and never kill; a probe or restart policy doesn't change how much memory the app needs.",
    },
    {
      id: "10-logs-previous",
      type: "quiz",
      prompt: "Pod `web` has containers `web` and `log-agent`. `log-agent` crashed and restarted. Which command shows why it crashed?",
      options: [
        "`k logs web -c log-agent --previous`",
        "`k logs web --previous`",
        "`k logs web -c log-agent -f`",
        "`k logs web --all-containers`",
      ],
      answer: 0,
      explain: "Without `-c` kubectl reads the default container, `web`. Without `--previous` you get the new run, not the one that crashed.",
    },
    {
      id: "10-top-metrics",
      type: "quiz",
      prompt: "`k top po` prints `error: Metrics API not available`. Why?",
      options: ["metrics-server isn't installed or isn't running", "The pods set no resource requests", "You lack RBAC to list pods", "`top` only works on nodes"],
      answer: 0,
      explain: "`kubectl top` reads the Metrics API, which metrics-server serves. Requests don't matter: `top` shows actual usage.",
    },
    {
      id: "10-debug-shell",
      type: "quiz",
      prompt: "The `api` image has no shell. You need `ps` inside the running pod, next to the app's processes. What do you run?",
      options: [
        `\`k debug -it $POD --image=${BUSYBOX} --target=api\``,
        "`k exec -it $POD -- sh`",
        "`k attach -it $POD -c api`",
        "`k logs $POD -c api -f`",
      ],
      answer: 0,
      explain: "`exec` needs a shell in the image, and `attach` connects to the app's own process. `debug --target` adds a busybox container that shares the app's process namespace.",
    },
    {
      id: "10-removed-api",
      type: "quiz",
      prompt: "`k apply` fails with `no matches for kind \"CronJob\" in version \"batch/v1beta1\"`. What do you do?",
      options: [
        "Change `apiVersion` to `batch/v1` and apply again",
        "Install the CronJob CRD first",
        "Apply again with `--validate=false`",
        "Run `kubectl convert`, built into kubectl",
      ],
      answer: 0,
      explain: "`batch/v1beta1` CronJob was removed in 1.25; `batch/v1` is served. It isn't a CRD, validation isn't the problem, and `kubectl convert` is a separate plugin.",
    },
    {
      id: "10-written-ready-500",
      type: "written",
      prompt: `In \`${NS}\`, every \`api\` pod is Running and 1/1 Ready, yet users get 500 errors. The readiness probe is a \`tcpSocket\` check on 8080. Walk through how you find the cause and what you change.`,
      seconds: 180,
      model: `First the evidence: \`k -n ${NS} logs -l app=api --tail=50\` shows the errors (say, the database refuses connections), and a test pod running \`wget -qO- api\` reproduces the 500. The probe passes because an open port only proves the process listens. I change readiness to \`httpGet\` on an endpoint like \`/ready\` that checks the app can serve, including its database, so broken pods leave the Service. I keep liveness on a plain \`/healthz\` without dependencies, or a database outage would restart every pod. Then \`k rollout status deploy/api\` and the test request again.`,
      keyPoints: [
        "Gathers evidence: logs of the api pods and a test request from inside the cluster",
        "Explains that tcpSocket only checks the port is open, not that the app can serve",
        "Changes readiness to an httpGet on an endpoint that reflects the app's real health",
        "Keeps liveness free of dependencies so an outage doesn't cause restart storms",
      ],
    },
  ],
};

export default level;
