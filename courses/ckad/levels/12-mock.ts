import type { Level } from "questie/authoring";
import { API_IMAGE, BUSYBOX, NS, WEB_IMAGE } from "../samples";

// Objectives: pick the right object for a requirement; solve exam-style tasks across all five domains under time
// pressure, with commands, YAML and a verification step; review a mock and plan hands-on practice.

const DOMAINS = `flowchart LR
  T[Task] --> D1[Design and build]
  T --> D2[Deployment]
  T --> D3[Observability]
  T --> D4[Config and security]
  T --> D5[Networking]`;

const level: Level = {
  id: "12-mock",
  order: 12,
  title: "CKAD mock exam",
  boss: true,
  theory: [
    {
      title: "How the mock works",
      tip: "Write what you'd type, then how you'd check it.",
      sources: [{ title: "CNCF curriculum", url: "https://github.com/cncf/curriculum" }],
      blocks: [
        { kind: "mermaid", src: DOMAINS, caption: "Eight tasks, every domain" },
        {
          kind: "md",
          text: `Eight tasks in 60 minutes, in the sample world of this course: namespace \`${NS}\`, Deployments \`web\` (\`${WEB_IMAGE}\`) and \`api\` (\`${API_IMAGE}\`). Answer each with the commands and YAML you'd type, plus one verification step. The grader judges it as if it ran against a cluster: a wrong field, namespace or flag fails the task.`,
        },
      ],
    },
    {
      title: "Practise for real",
      tip: "Speed comes from typing the commands, not from reading them.",
      sources: [
        { title: "killer.sh", url: "https://killer.sh" },
        { title: "Killercoda CKAD scenarios", url: "https://killercoda.com/killer-shell-ckad" },
        { title: "Tips for CKA and CKAD", url: "https://docs.linuxfoundation.org/tc-docs/certification/tips-cka-and-ckad" },
      ],
      blocks: [
        {
          kind: "md",
          text: `- Redo each task here on your kind cluster until it takes under 7 minutes.
- Killercoda has free CKAD scenarios in a browser terminal.
- Your exam registration includes two **killer.sh** sessions. They are harder than the exam; take the first a week before, review every task, take the second two days before.
- After each mock, redo your weakest task and write one line in a list of misses. Read the list before the next mock.`,
        },
      ],
    },
  ],
  challenges: [
    {
      id: "12-which-object",
      type: "sort",
      prompt: "Which object do you create for each requirement?",
      buckets: ["Job or CronJob", "NetworkPolicy", "Role + RoleBinding", "ResourceQuota"],
      items: [
        { text: "Run a backup every night at 02:00", bucket: 0 },
        { text: "Run a database migration once", bucket: 0 },
        { text: "Only `web` may reach `api`", bucket: 1 },
        { text: `Block all traffic into \`${NS}\`'s pods`, bucket: 1 },
        { text: `The CI ServiceAccount may list pods in \`${NS}\``, bucket: 2 },
        { text: `A user may read Secrets in \`${NS}\` only`, bucket: 2 },
        { text: `\`${NS}\` may use at most 4 CPUs in total`, bucket: 3 },
        { text: `Cap \`${NS}\` at 10 pods`, bucket: 3 },
      ],
      explain: "Run to completion: Job (once) or CronJob (on a schedule). Who can talk to whom: NetworkPolicy. Who can do what with the API: RBAC. How much a namespace may use: ResourceQuota.",
    },
    {
      id: "12-set-image",
      type: "multi",
      prompt: `Deployment \`web\` was created with \`k create deploy web --image=${WEB_IMAGE}\`. Which commands move it to \`nginx:1.28\`?`,
      options: [
        "`k set image deploy/web nginx=nginx:1.28`",
        "`k edit deploy web` and change the image",
        "`k set image deploy/web web=nginx:1.28`",
        "`k rollout restart deploy/web`",
      ],
      answers: [0, 1],
      explain: "`k create deploy` names the container after the image (`nginx`), not the Deployment, so `web=` finds no container. `rollout restart` recreates the pods with the same image.",
    },
    {
      id: "12-helm-upgrade",
      type: "cloze",
      prompt: `Upgrade release \`cache\` from chart \`acme/redis\` in \`${NS}\` to 2 replicas, installing it if it doesn't exist yet.`,
      lang: "bash",
      text: `helm {{1}} --{{2}} cache acme/redis \\
  -n ${NS} --{{3}} replicaCount=2`,
      blanks: [{ answers: ["upgrade"] }, { answers: ["install"] }, { answers: ["set"] }],
    },
    {
      id: "12-written-sidecar",
      type: "written",
      prompt: `In \`${NS}\`, create pod \`web-logs\`: container \`web\` runs \`${WEB_IMAGE}\`, and a sidecar \`tail\` (\`${BUSYBOX}\`) runs \`tail -F /var/log/nginx/access.log\`. Both share an \`emptyDir\` mounted at \`/var/log/nginx\`. The sidecar must start before \`web\`.`,
      seconds: 420,
      model: `Generate with \`k -n ${NS} run web-logs --image=${WEB_IMAGE} --dry-run=client -o yaml\`, then edit:
\`\`\`yaml
spec:
  volumes:
  - name: logs
    emptyDir: {}
  initContainers:
  - name: tail
    image: ${BUSYBOX}
    restartPolicy: Always
    command: ["sh", "-c", "tail -F /var/log/nginx/access.log"]
    volumeMounts:
    - name: logs
      mountPath: /var/log/nginx
  containers:
  - name: web
    image: ${WEB_IMAGE}
    volumeMounts:
    - name: logs
      mountPath: /var/log/nginx
\`\`\`
An init container with \`restartPolicy: Always\` is a native sidecar: it starts first and keeps running. Verify: \`k -n ${NS} get po web-logs\` shows 2/2, and \`k -n ${NS} logs web-logs -c tail\` prints requests after a test call.`,
      keyPoints: [
        "One emptyDir volume mounted at /var/log/nginx in both containers",
        "Sidecar tail declared as an initContainer with restartPolicy: Always so it starts first",
        "tail runs busybox with command tail -F /var/log/nginx/access.log",
        "Verifies 2/2 Running and reads the sidecar's logs with -c tail",
      ],
    },
    {
      id: "12-written-cronjob",
      type: "written",
      prompt: `In \`${NS}\`, create CronJob \`report\` that runs \`${BUSYBOX}\` with \`date\` every 15 minutes. Keep 2 successful Jobs, never run two at once, and kill a run that takes over 60 seconds. Then trigger one run now.`,
      seconds: 360,
      model: `\`k -n ${NS} create cronjob report --image=${BUSYBOX} --schedule="*/15 * * * *" --dry-run=client -o yaml -- date > report.yaml\`, then add:
\`\`\`yaml
spec:
  concurrencyPolicy: Forbid
  successfulJobsHistoryLimit: 2
  jobTemplate:
    spec:
      activeDeadlineSeconds: 60
\`\`\`
\`k apply -f report.yaml\`, then \`k -n ${NS} create job report-now --from=cronjob/report\` and \`k -n ${NS} logs job/report-now\`.`,
      keyPoints: [
        "Schedule */15 * * * * with busybox running date",
        "concurrencyPolicy: Forbid and successfulJobsHistoryLimit: 2 on the CronJob spec",
        "activeDeadlineSeconds: 60 on the Job spec inside jobTemplate",
        "Triggers a run with create job --from=cronjob/report and checks it",
      ],
    },
    {
      id: "12-written-config",
      type: "written",
      prompt: `In \`${NS}\`, create Secret \`api-db\` with \`DB_PASSWORD=s3cret\` and ConfigMap \`api-config\` with \`LOG_LEVEL=debug\`. Make every key of both an environment variable in Deployment \`api\`.`,
      seconds: 300,
      model: `\`\`\`bash
k -n ${NS} create secret generic api-db \\
  --from-literal=DB_PASSWORD=s3cret
k -n ${NS} create cm api-config \\
  --from-literal=LOG_LEVEL=debug
k -n ${NS} set env deploy/api --from=secret/api-db
k -n ${NS} set env deploy/api --from=configmap/api-config
\`\`\`
Or in the container spec: \`envFrom: [{secretRef: {name: api-db}}, {configMapRef: {name: api-config}}]\`. The change rolls out new pods. Verify: \`k -n ${NS} exec deploy/api -- env | grep -E 'DB_|LOG_'\`.`,
      keyPoints: [
        "Creates the generic Secret and the ConfigMap with --from-literal in namespace shop",
        "Injects all keys with envFrom (secretRef and configMapRef) or set env --from",
        "Changes the Deployment's pod template, so new pods roll out",
        "Verifies the variables inside a running pod",
      ],
    },
    {
      id: "12-written-rbac",
      type: "written",
      prompt: `In \`${NS}\`, create ServiceAccount \`deployer\` that may get, list and update Deployments in \`${NS}\` and nowhere else. Prove it.`,
      seconds: 300,
      model: `\`\`\`bash
k -n ${NS} create sa deployer
k -n ${NS} create role deployer \\
  --verb=get,list,update \\
  --resource=deployments
k -n ${NS} create rolebinding deployer \\
  --role=deployer \\
  --serviceaccount=${NS}:deployer
k auth can-i update deployments -n ${NS} \\
  --as=system:serviceaccount:${NS}:deployer   # yes
k auth can-i update deployments -n default \\
  --as=system:serviceaccount:${NS}:deployer   # no
\`\`\`
A Role and RoleBinding are namespaced, so the rights stop at \`${NS}\`.`,
      keyPoints: [
        "Role (not ClusterRole) with verbs get, list, update on deployments in shop",
        "RoleBinding in shop with --serviceaccount=shop:deployer",
        "Checks with kubectl auth can-i --as=system:serviceaccount:shop:deployer",
        "Shows both an allowed case in shop and a denied case in another namespace",
      ],
    },
    {
      id: "12-written-hardening",
      type: "written",
      prompt: `In \`${NS}\`, change Deployment \`api\` so its container runs as user 1000, refuses to run as root, has a read-only root filesystem and drops all capabilities. Give it requests of 100m CPU and 128Mi memory and a 256Mi memory limit. Which QoS class do its pods get?`,
      seconds: 420,
      model: `\`k -n ${NS} set resources deploy api --requests=cpu=100m,memory=128Mi --limits=memory=256Mi\`, then \`k -n ${NS} edit deploy api\` and add to the container:
\`\`\`yaml
securityContext:
  runAsUser: 1000
  runAsNonRoot: true
  readOnlyRootFilesystem: true
  allowPrivilegeEscalation: false
  capabilities:
    drop: ["ALL"]
\`\`\`
QoS: **Burstable**, since requests don't equal limits (and there's no CPU limit). Verify: \`k -n ${NS} rollout status deploy/api\`, then \`k -n ${NS} exec deploy/api -- id\` shows uid 1000.`,
      keyPoints: [
        "Container securityContext with runAsUser: 1000, runAsNonRoot: true and readOnlyRootFilesystem: true",
        "capabilities.drop includes ALL",
        "requests cpu 100m and memory 128Mi, limits memory 256Mi",
        "Names Burstable as the QoS class and says why",
      ],
    },
    {
      id: "12-written-canary",
      type: "written",
      prompt: `In \`${NS}\`, Deployment \`web\` runs 4 replicas of \`${WEB_IMAGE}\` with pod labels \`app=web, track=stable\`, behind Service \`web\` (selector \`app=web\`). Send about 20% of traffic to \`nginx:1.28\` without touching the Service.`,
      seconds: 420,
      model: `Add a second Deployment whose pods also carry \`app=web\`:
\`\`\`yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web-canary
  namespace: ${NS}
spec:
  replicas: 1
  selector:
    matchLabels:
      app: web
      track: canary
  template:
    metadata:
      labels:
        app: web
        track: canary
    spec:
      containers:
      - name: nginx
        image: nginx:1.28
\`\`\`
4 stable + 1 canary = 5 endpoints, so ~1 in 5 requests. Verify: \`k -n ${NS} get endpointslices -l kubernetes.io/service-name=web\` lists 5 addresses. To promote, set the new image on \`web\` and delete \`web-canary\`.`,
      keyPoints: [
        "New Deployment web-canary with pod labels app=web and track=canary",
        "Its selector includes track=canary so it doesn't overlap the stable Deployment",
        "Replica ratio 4:1 gives about 20% to the canary; the Service is unchanged",
        "Verifies 5 endpoints behind the Service",
      ],
    },
    {
      id: "12-written-probes",
      type: "written",
      prompt: `In \`${NS}\`, \`api\` pods restart every minute. Events say \`Liveness probe failed: Get "http://10.244.1.7:80/healthz": … connection refused\`. \`api\` listens on 8080, needs up to 60 s to start, and serves \`/ready\` once it can take traffic. Fix the probes.`,
      seconds: 420,
      model: `\`k -n ${NS} edit deploy api\`, container section:
\`\`\`yaml
startupProbe:
  httpGet:
    path: /healthz
    port: 8080
  periodSeconds: 5
  failureThreshold: 12
livenessProbe:
  httpGet:
    path: /healthz
    port: 8080
readinessProbe:
  httpGet:
    path: /ready
    port: 8080
\`\`\`
The liveness probe called port 80, where nothing listens. The startup probe gives 12 × 5 s = 60 s before liveness starts. Verify: \`k -n ${NS} rollout status deploy/api\`, then \`k -n ${NS} get po -l app=api\` shows 1/1 Ready and RESTARTS stays at 0.`,
      keyPoints: [
        "Identifies the liveness probe's port 80 as the cause and changes it to 8080",
        "Adds a startupProbe whose failureThreshold × periodSeconds covers 60 seconds",
        "Adds a readinessProbe with httpGet on /ready port 8080",
        "Verifies the rollout and that restarts stop",
      ],
    },
    {
      id: "12-written-ingress",
      type: "written",
      prompt: `In \`${NS}\`, \`api\` pods (label \`app=api\`) listen on 8080. Expose them as Service \`api\` on port 80, publish \`shop.example.com/api\` and everything under it through the \`nginx\` Ingress class, and allow traffic into \`api\` only from the namespace \`ingress-nginx\`.`,
      seconds: 480,
      model: `\`\`\`bash
k -n ${NS} expose deploy api --port=80 --target-port=8080
k -n ${NS} create ingress api --class=nginx \\
  --rule="shop.example.com/api*=api:80"
\`\`\`
\`\`\`yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: api-from-ingress
  namespace: ${NS}
spec:
  podSelector:
    matchLabels:
      app: api
  policyTypes: [Ingress]
  ingress:
  - from:
    - namespaceSelector:
        matchLabels:
          kubernetes.io/metadata.name: ingress-nginx
    ports:
    - port: 8080
\`\`\`
Verify: \`k -n ${NS} get endpointslices -l kubernetes.io/service-name=api\` lists the pods, and a test pod in \`${NS}\` times out on \`wget -T2 api\`.`,
      keyPoints: [
        "Service api with port 80 and targetPort 8080 selecting app=api",
        "Ingress with ingressClassName nginx, host shop.example.com, path /api with pathType Prefix, backend api:80",
        "NetworkPolicy on app=api allowing ingress only from namespaceSelector kubernetes.io/metadata.name: ingress-nginx on port 8080",
        "Verifies endpoints and that other pods are blocked",
      ],
    },
  ],
};

export default level;
