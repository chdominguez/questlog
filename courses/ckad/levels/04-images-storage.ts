import type { Level } from "questie/authoring";
import { hl } from "questie/authoring";
import { API_IMAGE, NS } from "../samples";

// Objectives: write a Dockerfile and build, tag, push and save an image; predict the imagePullPolicy and pull from
// a private registry with imagePullSecrets; claim storage with a PVC (dynamic or a static PV) and mount it;
// choose an access mode; tell ephemeral volumes from persistent ones.

const DOCKERFILE = `FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt
COPY . .
USER 1000
EXPOSE 8080
CMD ["python", "app.py"]`;

const BUILD = `podman build -t ${API_IMAGE} .
podman images | grep api
podman push ${API_IMAGE}
podman save -o api.tar \\
  ${API_IMAGE}`;

const PULL = `k create secret docker-registry \\
  ghcr-cred --docker-server=ghcr.io \\
  --docker-username=acme-bot \\
  --docker-password=$TOKEN`;

const PULL_SPEC = `spec:
  imagePullSecrets:
  - name: ghcr-cred
  containers:
  - name: api
    image: ${API_IMAGE}
    imagePullPolicy: IfNotPresent`;

const CLAIM = `flowchart LR
  Pod -->|claimName| PVC[PVC api-data]
  PVC -->|bound to| PV[PV]
  SC[StorageClass standard] -->|provisions| PV`;

const PVC = `apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: api-data
  namespace: ${NS}
spec:
  accessModes: [ReadWriteOnce]
  storageClassName: standard
  resources:
    requests:
      storage: 2Gi`;

const MOUNT = `spec:
  containers:
  - name: api
    image: ${API_IMAGE}
    volumeMounts:
    - name: data
      mountPath: /data
  volumes:
  - name: data
    persistentVolumeClaim:
      claimName: api-data`;

const PV = `apiVersion: v1
kind: PersistentVolume
metadata:
  name: api-pv
spec:
  capacity:
    storage: 2Gi
  accessModes: [ReadWriteOnce]
  storageClassName: manual
  hostPath:
    path: /mnt/api`;

const KIND = `k get storageclass
k apply -f pvc.yaml
k get pvc api-data
k apply -f api-pod.yaml
k get pvc,pv
k exec api -- sh -c 'date > /data/x'
k delete po api && k apply -f api-pod.yaml
k exec api -- cat /data/x`;

const level: Level = {
  id: "04-images-storage",
  order: 4,
  title: "Images and volumes",
  theory: [
    {
      title: "Build, tag, push, save",
      tip: "Copy the dependency list before the code, so a code change doesn't reinstall everything.",
      sources: [
        { title: "Images", url: "https://kubernetes.io/docs/concepts/containers/images/" },
        { title: "Dockerfile reference", url: "https://docs.docker.com/reference/dockerfile/" },
      ],
      blocks: [
        { kind: "code", lang: "text", src: DOCKERFILE, title: "Dockerfile", highlight: hl(DOCKERFILE, "COPY requirements", "CMD") },
        { kind: "code", lang: "bash", src: BUILD, title: "podman (docker takes the same flags)", highlight: hl(BUILD, "build -t", "save -o") },
        {
          kind: "md",
          text: `- Each instruction is a cached layer. Rarely changing steps go first.
- \`-t registry/repo:tag\` names the image; \`push\` needs that full name.
- \`save -o file.tar\` writes the image to a tarball, which exam tasks sometimes ask for.
- \`CMD\` becomes the default **args**, \`ENTRYPOINT\` the default **command** (level 1).`,
        },
      ],
    },
    {
      title: "Pull policy and private registries",
      tip: "No tag means `:latest`, and `:latest` means Always pull.",
      sources: [
        { title: "Images: pull policy", url: "https://kubernetes.io/docs/concepts/containers/images/#image-pull-policy" },
        { title: "Pull an image from a private registry", url: "https://kubernetes.io/docs/tasks/configure-pod-container/pull-image-private-registry/" },
      ],
      blocks: [
        {
          kind: "md",
          text: `When \`imagePullPolicy\` is left out, the API sets it:

| Image | Default policy |
|---|---|
| \`nginx\` or \`nginx:latest\` | \`Always\` |
| \`nginx:1.27\` | \`IfNotPresent\` |
| \`nginx@sha256:…\` | \`IfNotPresent\` |

\`Never\` only uses an image already on the node.`,
        },
        { kind: "code", lang: "bash", src: PULL, title: "Registry credentials", highlight: hl(PULL, "docker-registry") },
        { kind: "code", lang: "yaml", src: PULL_SPEC, title: "Use them in the pod", highlight: hl(PULL_SPEC, "imagePullSecrets") },
        {
          kind: "md",
          text: `A wrong name, tag or credential shows as \`ErrImagePull\`, then \`ImagePullBackOff\`. \`k describe po\` shows the registry's error in Events.`,
        },
      ],
    },
    {
      title: "PVC, PV and StorageClass",
      tip: "Pods ask for a claim; the claim gets bound to a volume.",
      sources: [
        { title: "Persistent volumes", url: "https://kubernetes.io/docs/concepts/storage/persistent-volumes/" },
        { title: "Storage classes", url: "https://kubernetes.io/docs/concepts/storage/storage-classes/" },
      ],
      blocks: [
        { kind: "mermaid", src: CLAIM, caption: "Dynamic provisioning" },
        { kind: "code", lang: "yaml", src: PVC, title: "pvc.yaml", highlight: hl(PVC, "accessModes", "storageClassName", "storage:") },
        { kind: "code", lang: "yaml", src: MOUNT, title: "Mount it", highlight: hl(MOUNT, "claimName") },
        {
          kind: "md",
          text: `- With a StorageClass, the PVC gets a new PV automatically (**dynamic** provisioning).
- With \`volumeBindingMode: WaitForFirstConsumer\` (kind's \`standard\` class), the PVC stays **Pending** until a pod uses it. That's normal.
- The PVC is namespaced; PVs and StorageClasses are cluster-wide.`,
        },
      ],
    },
    {
      title: "Static PVs",
      tip: "A PVC binds to a PV only if class, access mode and size all fit.",
      sources: [{ title: "Configure a pod to use a PersistentVolume", url: "https://kubernetes.io/docs/tasks/configure-pod-container/configure-persistent-volume-storage/" }],
      blocks: [
        { kind: "code", lang: "yaml", src: PV, title: "A hand-made PV", highlight: hl(PV, "storageClassName", "hostPath") },
        {
          kind: "md",
          text: `A PVC with \`storageClassName: manual\`, \`ReadWriteOnce\` and up to \`2Gi\` binds to it. A mismatch on any of the three leaves the PVC **Pending**.

**Reclaim policy**: hand-made PVs default to \`Retain\` (the data stays after the PVC is deleted); dynamically provisioned ones take the class's policy, usually \`Delete\`.`,
        },
      ],
    },
    {
      title: "Access modes",
      tip: "ReadWriteOnce is per node, not per pod.",
      sources: [{ title: "Persistent volumes: access modes", url: "https://kubernetes.io/docs/concepts/storage/persistent-volumes/#access-modes" }],
      blocks: [
        {
          kind: "md",
          text: `| Mode | Short | Who can mount it |
|---|---|---|
| ReadWriteOnce | RWO | Read-write by pods on **one node** |
| ReadOnlyMany | ROX | Read-only by many nodes |
| ReadWriteMany | RWX | Read-write by many nodes |
| ReadWriteOncePod | RWOP | Read-write by **one pod** (stable since 1.29) |

The storage driver decides which modes it supports: most block storage is RWO only.`,
        },
        {
          kind: "drill",
          pairs: [
            { left: "RWO", right: "Read-write, one node" },
            { left: "ROX", right: "Read-only, many nodes" },
            { left: "RWX", right: "Read-write, many nodes" },
            { left: "RWOP", right: "Read-write, one pod" },
          ],
        },
      ],
    },
    {
      title: "Ephemeral or persistent",
      tip: "If the data must survive the pod, it needs a PVC.",
      sources: [{ title: "Ephemeral volumes", url: "https://kubernetes.io/docs/concepts/storage/ephemeral-volumes/" }],
      blocks: [
        {
          kind: "md",
          text: `| Volume | Lives as long as |
|---|---|
| \`emptyDir\` | The pod |
| \`configMap\`, \`secret\` | The pod (content from the object) |
| Generic \`ephemeral\` (a PVC template in the pod) | The pod |
| \`persistentVolumeClaim\` | The PVC, past any pod |`,
        },
      ],
    },
    {
      title: "Try it on kind",
      sources: [{ title: "kind quick start", url: "https://kind.sigs.k8s.io/docs/user/quick-start/" }],
      blocks: [
        { kind: "code", lang: "bash", src: KIND, title: "Data that outlives the pod" },
        {
          kind: "md",
          text: `The PVC waits in Pending until the pod is applied. After the pod is deleted and recreated, the file is still in \`/data\`.`,
        },
      ],
    },
  ],
  challenges: [
    {
      id: "04-default-pull",
      type: "quiz",
      prompt: "A pod uses `image: nginx` with no `imagePullPolicy`. What policy does it get?",
      options: ["`Always`", "`IfNotPresent`", "`Never`"],
      answer: 0,
      explain: "No tag means `:latest`, and `:latest` defaults to `Always`. A fixed tag like `nginx:1.27` defaults to `IfNotPresent`.",
    },
    {
      id: "04-build-order",
      type: "order",
      prompt: `Ship a new \`api\` image to the running Deployment.`,
      steps: [
        "`podman build -t ghcr.io/acme/api:2.2.0 .`",
        "`podman push ghcr.io/acme/api:2.2.0`",
        "`k set image deploy/api api=ghcr.io/acme/api:2.2.0`",
        "`k rollout status deploy/api`",
      ],
      explain: "The cluster pulls from the registry, so the image must be pushed before the Deployment points at it. Use a new tag: the same image string changes nothing, so nothing rolls out.",
    },
    {
      id: "04-access-modes",
      type: "match",
      prompt: "Match each access mode to who can mount the volume.",
      pairs: [
        { left: "ReadWriteOnce", right: "Read-write, pods on one node" },
        { left: "ReadOnlyMany", right: "Read-only, many nodes" },
        { left: "ReadWriteMany", right: "Read-write, many nodes" },
        { left: "ReadWriteOncePod", right: "Read-write, a single pod" },
      ],
      explain: "Only ReadWriteOncePod limits the volume to one pod; ReadWriteOnce allows several pods if they're on the same node.",
    },
    {
      id: "04-pvc-cloze",
      type: "cloze",
      prompt: "A 2Gi claim, read-write from one node, from the `standard` class.",
      lang: "yaml",
      text: `apiVersion: v1
kind: {{1}}
metadata:
  name: api-data
spec:
  accessModes: [{{2}}]
  storageClassName: standard
  resources:
    {{3}}:
      storage: 2Gi`,
      blanks: [
        { answers: ["PersistentVolumeClaim"], exact: true },
        { answers: ["ReadWriteOnce"], exact: true },
        { answers: ["requests"], exact: true },
      ],
    },
    {
      id: "04-claim-bug",
      type: "bug",
      prompt: "Goal: mount the claim `api-data` at `/data`. Which line is wrong?",
      lang: "yaml",
      lines: [
        "containers:",
        "- name: api",
        `  image: ${API_IMAGE}`,
        "  volumeMounts:",
        "  - name: data",
        "    mountPath: /data",
        "volumes:",
        "- name: data",
        "  persistentVolumeClaim:",
        "    name: api-data",
      ],
      answer: 9,
      explain: "The field is `claimName`. `name` is an unknown field there, so kubectl rejects the pod and `claimName` is still missing.",
    },
    {
      id: "04-pending-pvc",
      type: "quiz",
      prompt: "On kind, a new PVC on the `standard` class stays `Pending` and no pod uses it yet. Why?",
      options: [
        "The class binds on first consumer: it waits for a pod",
        "kind can't provision storage dynamically",
        "PVCs stay Pending until a PV is created by hand",
        "The PVC needs `ReadWriteMany`",
      ],
      answer: 0,
      explain: "`WaitForFirstConsumer` delays provisioning until a pod is scheduled, so the volume is created on the right node.",
    },
    {
      id: "04-rwop",
      type: "quiz",
      prompt: "Which access mode stops a second pod from mounting the volume, even on the same node?",
      options: ["ReadWriteOncePod", "ReadWriteOnce", "ReadOnlyMany", "ReadWriteMany"],
      answer: 0,
      explain: "ReadWriteOnce is per node, so two pods on that node can both mount it. ReadWriteOncePod allows exactly one pod.",
    },
    {
      id: "04-lifetime-sort",
      type: "sort",
      prompt: "Does the data survive deleting the pod?",
      buckets: ["Gone with the pod", "Survives the pod"],
      items: [
        { text: "`emptyDir`", bucket: 0 },
        { text: "`emptyDir: { medium: Memory }`", bucket: 0 },
        { text: "Generic `ephemeral` volume", bucket: 0 },
        { text: "PVC from a StorageClass", bucket: 1 },
        { text: "PVC bound to a static PV", bucket: 1 },
      ],
      explain: "Ephemeral volumes are created and deleted with the pod. A PVC outlives every pod that mounts it.",
    },
    {
      id: "04-fc-save",
      type: "flashcard",
      prompt: `Write the image \`${API_IMAGE}\` to the file \`api.tar\``,
      back: `\`podman save -o api.tar ${API_IMAGE}\` (or \`docker save -o …\`)`,
    },
    {
      id: "04-written-pvc",
      type: "written",
      prompt: `Task: in \`${NS}\`, create a PVC \`api-data\` (2Gi, ReadWriteOnce, class \`standard\`) and a pod \`api\` (\`${API_IMAGE}\`) that mounts it at \`/data\`. Give the YAML and how you check it.`,
      seconds: 240,
      model: `PVC: \`apiVersion: v1\`, \`kind: PersistentVolumeClaim\`, \`name: api-data\`, \`namespace: ${NS}\`, \`spec.accessModes: [ReadWriteOnce]\`, \`storageClassName: standard\`, \`resources.requests.storage: 2Gi\`. Pod: \`k -n ${NS} run api --image=${API_IMAGE} --dry-run=client -o yaml > api.yaml\`, add \`volumes: [{name: data, persistentVolumeClaim: {claimName: api-data}}]\` and on the container \`volumeMounts: [{name: data, mountPath: /data}]\`. Apply both, then \`k -n ${NS} get pvc api-data\` shows Bound and \`k -n ${NS} exec api -- df -h /data\` shows the volume.`,
      keyPoints: [
        "PVC with ReadWriteOnce, storageClassName standard and requests.storage 2Gi in namespace shop",
        "Pod volume uses persistentVolumeClaim.claimName: api-data",
        "Container volumeMounts uses the same volume name with mountPath /data",
        "Checks the PVC is Bound and the mount exists",
      ],
    },
  ],
};

export default level;
