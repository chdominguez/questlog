import type { Level } from "questie/authoring";
import { hl } from "questie/authoring";
import { API_IMAGE, NS } from "../samples";

// Objectives: create ConfigMaps and Secrets from literals and files; inject them as single env vars, with envFrom,
// and as files; read and decode a Secret and say what base64 does not protect; predict which changes reach a
// running pod; make a ConfigMap immutable.

const CREATE = `k create cm api-config \\
  --from-literal=LOG_LEVEL=info \\
  --from-file=app.properties

k create secret generic api-db \\
  --from-literal=DB_USER=api \\
  --from-literal=DB_PASSWORD=s3cret`;

const CM = `apiVersion: v1
kind: ConfigMap
metadata:
  name: api-config
  namespace: ${NS}
data:
  LOG_LEVEL: info
  app.properties: |
    cache.ttl=60
    feature.search=true`;

const DECODE = `k get secret api-db -o yaml
# data:
#   DB_PASSWORD: czNjcmV0
#   DB_USER: YXBp

k get secret api-db \\
  -o jsonpath='{.data.DB_PASSWORD}' \\
  | base64 -d
# s3cret`;

const SECRET_YAML = `apiVersion: v1
kind: Secret
metadata:
  name: api-db
type: Opaque
stringData:
  DB_USER: api
  DB_PASSWORD: s3cret`;

const ENV = `containers:
- name: api
  image: ${API_IMAGE}
  env:
  - name: LOG_LEVEL
    valueFrom:
      configMapKeyRef:
        name: api-config
        key: LOG_LEVEL
  - name: DB_PASSWORD
    valueFrom:
      secretKeyRef:
        name: api-db
        key: DB_PASSWORD
  envFrom:
  - secretRef:
      name: api-db`;

const FILES = `containers:
- name: api
  image: ${API_IMAGE}
  volumeMounts:
  - name: config
    mountPath: /etc/api
    readOnly: true
volumes:
- name: config
  configMap:
    name: api-config
    items:
    - key: app.properties
      path: app.properties`;

const KIND = `k create cm api-config \\
  --from-literal=LOG_LEVEL=info
k run cfg --image=busybox:1.36 \\
  --dry-run=client -o yaml \\
  -- sleep 3600 > cfg.yaml
# add envFrom + a configMap volume
k apply -f cfg.yaml
k exec cfg -- env | grep LOG
k edit cm api-config
k exec cfg -- cat /etc/api/LOG_LEVEL`;

const level: Level = {
  id: "05-config",
  order: 5,
  title: "ConfigMaps and Secrets",
  theory: [
    {
      title: "Create them from literals and files",
      tip: "With `--from-file`, the file name becomes the key.",
      sources: [
        { title: "Configure a pod to use a ConfigMap", url: "https://kubernetes.io/docs/tasks/configure-pod-container/configure-pod-configmap/" },
        { title: "Managing Secrets using kubectl", url: "https://kubernetes.io/docs/tasks/configmap-secret/managing-secret-using-kubectl/" },
      ],
      blocks: [
        { kind: "code", lang: "bash", src: CREATE, title: "Imperative", highlight: hl(CREATE, "--from-file", "secret generic") },
        { kind: "code", lang: "yaml", src: CM, title: "The ConfigMap it makes", highlight: hl(CM, "app.properties: |") },
        {
          kind: "md",
          text: `- \`--from-literal=K=V\`: one key per flag.
- \`--from-file=app.properties\`: key \`app.properties\`, value the whole file. \`--from-file=props=app.properties\` picks the key name.
- \`--from-env-file=.env\`: one key per \`K=V\` line.
- Secrets take the same flags after \`secret generic\`. Other types: \`secret tls\` and \`secret docker-registry\`.`,
        },
      ],
    },
    {
      title: "Secrets are base64, not encrypted",
      tip: "Anyone who can read the Secret can decode it.",
      sources: [{ title: "Secrets", url: "https://kubernetes.io/docs/concepts/configuration/secret/" }],
      blocks: [
        { kind: "code", lang: "bash", src: DECODE, title: "Read one value", highlight: hl(DECODE, "base64 -d") },
        { kind: "code", lang: "yaml", src: SECRET_YAML, title: "Plain text in, base64 stored", highlight: hl(SECRET_YAML, "stringData") },
        {
          kind: "md",
          text: `- \`data\` values must be base64; \`stringData\` takes plain text and the API encodes it.
- base64 is an **encoding**: it keeps binary values safe in YAML, it doesn't hide them.
- Protection comes from RBAC on \`secrets\`, and from encryption at rest, which the cluster admin configures.
- Encoding by hand: \`echo -n s3cret | base64\`. Without \`-n\`, the newline gets encoded too.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "05-p-base64",
            type: "quiz",
            prompt: "`DB_PASSWORD: czNjcmV0` sits under `data` in a Secret. What is it?",
            options: ["The password, base64-encoded", "The password, encrypted with the cluster key", "A hash of the password"],
            answer: 0,
          },
        },
      ],
    },
    {
      title: "As environment variables",
      tip: "`valueFrom` takes one key; `envFrom` takes them all.",
      sources: [{ title: "Distribute credentials using Secrets", url: "https://kubernetes.io/docs/tasks/inject-data-application/distribute-credentials-secure/" }],
      blocks: [
        { kind: "code", lang: "yaml", src: ENV, title: "One key, or every key", highlight: hl(ENV, "configMapKeyRef", "secretKeyRef", "envFrom", "secretRef") },
        {
          kind: "md",
          text: `| Reference | Where | Brings in |
|---|---|---|
| \`configMapKeyRef\`, \`secretKeyRef\` | \`env[].valueFrom\` | One key, under the env name you choose |
| \`configMapRef\`, \`secretRef\` | \`envFrom[]\` | Every key, named after the key |

A missing ConfigMap or key keeps the container from starting (\`CreateContainerConfigError\`), unless the reference has \`optional: true\`.`,
        },
        {
          kind: "drill",
          pairs: [
            { left: "`configMapKeyRef`", right: "One ConfigMap key, under env" },
            { left: "`secretKeyRef`", right: "One Secret key, under env" },
            { left: "`configMapRef`", right: "All ConfigMap keys, under envFrom" },
            { left: "`secretRef`", right: "All Secret keys, under envFrom" },
          ],
        },
      ],
    },
    {
      title: "As files",
      tip: "Each key becomes one file in the mount directory.",
      sources: [{ title: "ConfigMaps: using ConfigMaps as files", url: "https://kubernetes.io/docs/concepts/configuration/configmap/#using-configmaps-as-files-from-a-pod" }],
      blocks: [
        { kind: "code", lang: "yaml", src: FILES, title: "/etc/api/app.properties", highlight: hl(FILES, "mountPath", "items:") },
        {
          kind: "md",
          text: `- Without \`items\`, every key becomes a file: \`/etc/api/LOG_LEVEL\` and \`/etc/api/app.properties\`.
- With \`items\`, only the listed keys appear, at the \`path\` you give.
- The mount **hides** whatever the image had in \`/etc/api\`. To drop one file into an existing directory, mount with \`subPath\`, at the cost of updates (next card).
- A Secret volume works the same way: \`secret: { secretName: api-db }\`.`,
        },
      ],
    },
    {
      title: "Which changes reach a running pod",
      tip: "Env vars are read once, at container start.",
      sources: [{ title: "ConfigMaps: mounted ConfigMaps are updated automatically", url: "https://kubernetes.io/docs/concepts/configuration/configmap/#mounted-configmaps-are-updated-automatically" }],
      blocks: [
        {
          kind: "md",
          text: `| How it's used | After \`k edit cm api-config\` |
|---|---|
| \`env\` / \`envFrom\` | Nothing changes until the container restarts |
| Volume mount | Files update after the kubelet syncs (up to about a minute) |
| Volume mount with \`subPath\` | Never updates |

To pick up env changes: \`k rollout restart deploy/api\`. The app must also re-read the file for a volume update to matter.`,
        },
      ],
    },
    {
      title: "Immutable ConfigMaps and Secrets",
      tip: "Immutable is one-way: to change it, delete and recreate.",
      sources: [{ title: "Immutable ConfigMaps", url: "https://kubernetes.io/docs/concepts/configuration/configmap/#configmap-immutable" }],
      blocks: [
        {
          kind: "md",
          text: `Set \`immutable: true\` at the top level (next to \`data\`). The API then rejects any change to \`data\`, and you can't set it back to false. The kubelet stops watching it, which takes load off the API server in big clusters.

A common pattern: put a version in the name (\`api-config-v2\`), create the new one and point the Deployment at it, which also rolls the pods.`,
        },
      ],
    },
    {
      title: "Try it on kind",
      sources: [{ title: "Configure a pod to use a ConfigMap", url: "https://kubernetes.io/docs/tasks/configure-pod-container/configure-pod-configmap/" }],
      blocks: [
        { kind: "code", lang: "bash", src: KIND, title: "Env vs file after an edit" },
        {
          kind: "md",
          text: `Change \`LOG_LEVEL\` to \`debug\`. Within about a minute the file shows \`debug\`, while \`env\` still shows \`info\` until the pod is recreated.`,
        },
      ],
    },
  ],
  challenges: [
    {
      id: "05-create-secret",
      type: "quiz",
      prompt: "Which command creates a Secret `api-db` with the key `DB_PASSWORD`?",
      options: [
        "`k create secret generic api-db --from-literal=DB_PASSWORD=s3cret`",
        "`k create secret api-db --from-literal=DB_PASSWORD=s3cret`",
        "`k create cm api-db --from-literal=DB_PASSWORD=s3cret --secret`",
        "`k create secret tls api-db --from-literal=DB_PASSWORD=s3cret`",
      ],
      answer: 0,
      explain: "`create secret` needs a type: `generic` for arbitrary keys. `tls` takes `--cert` and `--key`, and `create cm` has no `--secret` flag.",
    },
    {
      id: "05-secret-key-cloze",
      type: "cloze",
      prompt: "Set `DB_PASSWORD` from the key of the same name in Secret `api-db`.",
      lang: "yaml",
      text: `env:
- name: DB_PASSWORD
  {{1}}:
    {{2}}:
      name: api-db
      {{3}}: DB_PASSWORD`,
      blanks: [{ answers: ["valueFrom"], exact: true }, { answers: ["secretKeyRef"], exact: true }, { answers: ["key"], exact: true }],
    },
    {
      id: "05-env-ref-bug",
      type: "bug",
      prompt: "Goal: `LOG_LEVEL` comes from the key `LOG_LEVEL` in ConfigMap `api-config`. Which line is wrong?",
      lang: "yaml",
      lines: [
        "env:",
        "- name: LOG_LEVEL",
        "  valueFrom:",
        "    configMapRef:",
        "      name: api-config",
        "      key: LOG_LEVEL",
      ],
      answer: 3,
      explain: "Under `valueFrom` the reference is `configMapKeyRef`. `configMapRef` belongs under `envFrom` and has no `key`.",
    },
    {
      id: "05-file-path",
      type: "quiz",
      prompt: "ConfigMap `api-config` has keys `LOG_LEVEL` and `app.properties`, mounted with no `items` at `/etc/api`. Which file holds the properties?",
      options: ["`/etc/api/app.properties`", "`/etc/api/api-config/app.properties`", "`/etc/api` itself", "`/etc/api/config/app.properties`"],
      answer: 0,
      explain: "Every key becomes a file named after the key, directly in the mount path.",
    },
    {
      id: "05-updates-sort",
      type: "sort",
      prompt: "You edit the ConfigMap. Does the running container see the change?",
      buckets: ["Updates in place", "Only after a restart"],
      items: [
        { text: "ConfigMap mounted as a volume", bucket: 0 },
        { text: "Secret mounted as a volume", bucket: 0 },
        { text: "`env` with `configMapKeyRef`", bucket: 1 },
        { text: "`envFrom` with `configMapRef`", bucket: 1 },
        { text: "One file mounted with `subPath`", bucket: 1 },
      ],
      explain: "Env vars are set at container start. Volume files are refreshed by the kubelet, except `subPath` mounts, which never update.",
    },
    {
      id: "05-immutable",
      type: "multi",
      style: "truefalse",
      prompt: "After setting `immutable: true` on a ConfigMap, you can set it back to `false` with `k edit` and then change the data.",
      options: ["True", "False"],
      answers: [1],
      explain: "Immutable is one-way. Delete the ConfigMap and create it again, or create a new one with a new name.",
    },
    {
      id: "05-fc-decode",
      type: "flashcard",
      prompt: "Print the decoded `DB_PASSWORD` from Secret `api-db`",
      back: "`k get secret api-db -o jsonpath='{.data.DB_PASSWORD}' | base64 -d`",
    },
    {
      id: "05-written-inject",
      type: "written",
      prompt: `Task: in \`${NS}\`, create ConfigMap \`api-config\` with \`LOG_LEVEL=info\` and Secret \`api-db\` with \`DB_PASSWORD=s3cret\`. Deployment \`api\` must get every key of both as env vars. Give the commands and the YAML change.`,
      seconds: 240,
      model: `\`k -n ${NS} create cm api-config --from-literal=LOG_LEVEL=info\` and \`k -n ${NS} create secret generic api-db --from-literal=DB_PASSWORD=s3cret\`. Then \`k -n ${NS} edit deploy api\` and under the container add \`envFrom: [{configMapRef: {name: api-config}}, {secretRef: {name: api-db}}]\`. Saving the template change rolls out new pods. Check with \`k -n ${NS} exec deploy/api -- env | grep -E 'LOG_LEVEL|DB_PASSWORD'\`.`,
      keyPoints: [
        "Creates the ConfigMap and a generic Secret with --from-literal in namespace shop",
        "Uses envFrom with configMapRef and secretRef on the api container",
        "Edits the Deployment's pod template (so new pods roll out), not a single pod",
        "Verifies the env vars inside a running pod",
      ],
    },
    {
      id: "05-written-stale",
      type: "written",
      prompt: "You changed `LOG_LEVEL` in `api-config` to `debug` ten minutes ago. Pods of `api` read it with `envFrom` and still log at `info`. Why, and how do you fix it?",
      seconds: 120,
      model: "Env vars are copied into the container when it starts and never change afterwards, so the running pods still have `info`. Restart them: `k rollout restart deploy/api`, which rolls new pods that read `debug`. If the app should pick up changes without restarts, mount the ConfigMap as a volume (no subPath) and have the app re-read the file.",
      keyPoints: [
        "Env vars are set once at container start and don't follow ConfigMap edits",
        "Fix with k rollout restart deploy/api (or another template change)",
        "Volume mounts update in place (except subPath), as an alternative",
        "The app itself must re-read a mounted file to use the new value",
      ],
    },
  ],
};

export default level;
