import type { Level } from "questie/authoring";
import { hl } from "questie/authoring";
import { NS } from "../samples";

// Objectives: install, upgrade and roll back a Helm release with values, and predict which value wins; render a
// chart without installing it; build a Kustomize overlay (resources, namePrefix, images, patches) and apply it with
// -k; write a CRD and a custom resource that apply; say what an operator adds on top of a CRD.

const HELM = `helm repo add podinfo \\
  https://stefanprodan.github.io/podinfo
helm repo update
helm show values podinfo/podinfo
helm upgrade --install web \\
  podinfo/podinfo -n ${NS} \\
  -f values.yaml --set replicaCount=3
helm list -n ${NS}
helm history web -n ${NS}
helm rollback web 1 -n ${NS}`;

const BASE = `# base/kustomization.yaml
resources:
- deploy.yaml
- svc.yaml`;

const OVERLAY = `# overlays/prod/kustomization.yaml
namespace: ${NS}
namePrefix: prod-
resources:
- ../../base
images:
- name: ghcr.io/acme/api
  newTag: 2.2.0
patches:
- path: replicas.yaml`;

const PATCH = `# overlays/prod/replicas.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  replicas: 3`;

const CRD = `apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: backups.shop.acme.dev
spec:
  group: shop.acme.dev
  scope: Namespaced
  names:
    kind: Backup
    plural: backups
    singular: backup
    shortNames: ["bk"]
  versions:
  - name: v1
    served: true
    storage: true
    schema:
      openAPIV3Schema:
        type: object
        properties:
          spec:
            type: object
            properties:
              schedule:
                type: string`;

const CR = `apiVersion: shop.acme.dev/v1
kind: Backup
metadata:
  name: nightly
  namespace: ${NS}
spec:
  schedule: "0 2 * * *"`;

const KIND = `helm repo add podinfo \\
  https://stefanprodan.github.io/podinfo
helm install web podinfo/podinfo
helm upgrade web podinfo/podinfo \\
  --set replicaCount=2
helm history web
helm rollback web 1
k kustomize overlays/prod
k apply -k overlays/prod`;

const level: Level = {
  id: "09-helm-kustomize-crds",
  order: 9,
  title: "Helm, Kustomize and CRDs",
  theory: [
    {
      title: "Helm: charts, releases, revisions",
      tip: "`upgrade --install` works whether or not the release exists yet.",
      sources: [
        { title: "Helm: Using Helm", url: "https://helm.sh/docs/intro/using_helm/" },
        { title: "helm upgrade", url: "https://helm.sh/docs/helm/helm_upgrade/" },
      ],
      blocks: [
        { kind: "code", lang: "bash", src: HELM, title: "Release web from chart podinfo", highlight: hl(HELM, "upgrade --install", "--set", "rollback") },
        {
          kind: "md",
          text: `- A **chart** is a package of templates; a **release** is one install of it, with a name and a namespace. Every install, upgrade or rollback adds a **revision**.
- Values: the chart's defaults, then each \`-f\` file in order, then \`--set\`. **\`--set\` wins**, and a later \`-f\` beats an earlier one.
- \`helm rollback web 1\` goes back to revision 1 (and creates a new revision). \`helm uninstall web\` deletes the release.
- Releases are namespaced: \`helm list -A\` shows all of them.`,
        },
      ],
    },
    {
      title: "See before you install",
      tip: "`helm template` and `k kustomize` print YAML and touch nothing.",
      sources: [
        { title: "helm template", url: "https://helm.sh/docs/helm/helm_template/" },
        { title: "helm get", url: "https://helm.sh/docs/helm/helm_get/" },
      ],
      blocks: [
        {
          kind: "drill",
          pairs: [
            { left: "`helm show values podinfo/podinfo`", right: "The chart's default values" },
            { left: "`helm template web podinfo/podinfo`", right: "Renders YAML, installs nothing" },
            { left: "`helm get values web`", right: "Values a release was installed with" },
            { left: "`helm history web`", right: "The release's revisions" },
            { left: "`helm search repo podinfo`", right: "Charts in added repos" },
          ],
        },
      ],
    },
    {
      title: "Kustomize: a base and overlays",
      tip: "Kustomize patches plain YAML; there are no templates.",
      sources: [
        { title: "Declarative Management Using Kustomize", url: "https://kubernetes.io/docs/tasks/manage-kubernetes-objects/kustomization/" },
        { title: "Kustomize reference", url: "https://kubectl.docs.kubernetes.io/references/kustomize/kustomization/" },
      ],
      blocks: [
        { kind: "code", lang: "yaml", src: BASE, title: "base", highlight: hl(BASE, "resources") },
        { kind: "code", lang: "yaml", src: OVERLAY, title: "prod overlay", highlight: hl(OVERLAY, "namePrefix", "newTag", "path:") },
        { kind: "code", lang: "yaml", src: PATCH, title: "A patch names the object it changes", highlight: hl(PATCH, "name: api", "replicas") },
        {
          kind: "md",
          text: `- \`resources\`: files or directories (another kustomization) to include.
- \`namespace\`, \`namePrefix\`: set on every object; references (e.g. a Deployment's ConfigMap) are renamed too.
- \`images\`: change an image's tag or name without editing the Deployment.
- \`patches\`: change fields of the object the patch names (here \`api\` gets 3 replicas).
- \`configMapGenerator\`: builds a ConfigMap with a hash suffix, so a content change rolls the pods.
- \`k kustomize overlays/prod\` prints the result; \`k apply -k overlays/prod\` applies it.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "09-p-apply-k",
            type: "cloze",
            prompt: "Apply the prod overlay.",
            lang: "bash",
            text: "k apply {{1}} overlays/prod",
            blanks: [{ answers: ["-k"] }],
            bank: ["-k", "-f", "-R"],
          },
        },
      ],
    },
    {
      title: "CRDs: new kinds in the API",
      tip: "A CRD's name is always `<plural>.<group>`.",
      sources: [{ title: "Extend the Kubernetes API with CustomResourceDefinitions", url: "https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/" }],
      blocks: [
        { kind: "code", lang: "yaml", src: CRD, title: "Define kind Backup", highlight: hl(CRD, "name: backups", "group:", "storage") },
        { kind: "code", lang: "yaml", src: CR, title: "Then create one", highlight: hl(CR, "apiVersion", "kind") },
        {
          kind: "md",
          text: `- The custom resource's \`apiVersion\` is \`<group>/<version>\`. Exactly one version has \`storage: true\`.
- After applying the CRD: \`k get backups\` (or \`k get bk\`), \`k explain backup.spec\`, \`k api-resources --api-group=shop.acme.dev\`.
- On its own a CRD only stores objects; nothing acts on them.`,
        },
      ],
    },
    {
      title: "Operators: a controller for your CRD",
      tip: "An operator watches custom resources and makes the cluster match them.",
      sources: [{ title: "Operator pattern", url: "https://kubernetes.io/docs/concepts/extend-kubernetes/operator/" }],
      blocks: [
        {
          kind: "md",
          text: `An **operator** is a controller, usually a Deployment, that watches custom resources and runs a **reconcile loop**: read the desired state from the \`Backup\`, compare it with what exists, create or change real objects (a CronJob, a PVC) until they match, and report back in \`status\`.

On the exam you install operators (often with Helm or a YAML bundle), then create and inspect their custom resources with plain \`kubectl\`.`,
        },
      ],
    },
    {
      title: "Try it on kind",
      blocks: [
        { kind: "code", lang: "bash", src: KIND, title: "A release and an overlay" },
        { kind: "md", text: "After the rollback, `helm history web` shows 3 revisions: the rollback is a new one. Save the CRD and the Backup above to files and apply them in that order: the Backup fails until the CRD exists." },
      ],
    },
  ],
  challenges: [
    {
      id: "09-upgrade-install",
      type: "quiz",
      prompt: "What does `helm upgrade --install web podinfo/podinfo` do?",
      options: [
        "Installs `web` if it doesn't exist, upgrades it otherwise",
        "Always installs a new release called `web`",
        "Upgrades `web`, and fails if it doesn't exist",
        "Installs the chart's latest version into every release",
      ],
      answer: 0,
      explain: "Without `--install`, `helm upgrade` fails on a missing release. With it, one command works for the first deploy and every later one.",
    },
    {
      id: "09-values-win",
      type: "quiz",
      prompt: "The chart's default is `replicaCount: 1`, `values.yaml` sets 2, and you run `helm upgrade web podinfo/podinfo -f values.yaml --set replicaCount=3`. How many replicas?",
      options: ["3", "2", "1", "The command fails: the value is set twice"],
      answer: 0,
      explain: "Defaults, then `-f` files in order, then `--set`. The last layer wins.",
    },
    {
      id: "09-helm-cloze",
      type: "cloze",
      prompt: "Install or upgrade release `web` with 3 replicas, then go back to revision 1.",
      lang: "bash",
      text: `helm {{1}} --install web podinfo/podinfo -n ${NS} --{{2}} replicaCount=3\nhelm {{3}} web 1 -n ${NS}`,
      blanks: [{ answers: ["upgrade"] }, { answers: ["set"] }, { answers: ["rollback"] }],
    },
    {
      id: "09-kustomize-match",
      type: "match",
      prompt: "Match each kustomization field to what it does.",
      pairs: [
        { left: "`resources`", right: "Files or bases to include" },
        { left: "`namePrefix`", right: "Prepended to every object's name" },
        { left: "`images`", right: "Changes an image tag without editing YAML" },
        { left: "`patches`", right: "Changes fields of a named object" },
        { left: "`configMapGenerator`", right: "Builds a ConfigMap with a hash suffix" },
      ],
      explain: "`k kustomize <dir>` shows the result of all of them.",
    },
    {
      id: "09-crd-name-bug",
      type: "bug",
      prompt: "This CRD should define kind `Backup` in group `shop.acme.dev`. Which line makes the API server reject it?",
      lang: "yaml",
      lines: [
        "apiVersion: apiextensions.k8s.io/v1",
        "kind: CustomResourceDefinition",
        "metadata:",
        "  name: backup.shop.acme.dev",
        "spec:",
        "  group: shop.acme.dev",
        "  scope: Namespaced",
        "  names:",
        "    kind: Backup",
        "    plural: backups",
      ],
      answer: 3,
      explain: "The name must be `<plural>.<group>`: `backups.shop.acme.dev`. The singular form doesn't match `names.plural`.",
    },
    {
      id: "09-render-overlay",
      type: "quiz",
      prompt: "Print the YAML that `overlays/prod` produces, without changing the cluster.",
      options: ["`k kustomize overlays/prod`", "`k apply -f overlays/prod`", "`k get -k overlays/prod`", "`helm template overlays/prod`"],
      answer: 0,
      explain: "`apply -f` applies the raw files (and changes the cluster); `get -k` shows the live objects; `helm template` needs a chart.",
    },
    {
      id: "09-operator",
      type: "quiz",
      prompt: "A CRD `backups.shop.acme.dev` exists and you create a `Backup`. Nothing happens. What's missing?",
      options: [
        "A controller (operator) that watches Backups and acts on them",
        "A RoleBinding for the `Backup` kind",
        "`storage: true` on the CRD's version",
        "A Service that exposes the CRD",
      ],
      answer: 0,
      explain: "A CRD only teaches the API server to store Backups. If `storage: true` were missing, the CRD itself would be rejected, not the Backup ignored.",
    },
    {
      id: "09-helm-or-kustomize",
      type: "sort",
      prompt: "Helm or Kustomize?",
      buckets: ["Helm", "Kustomize"],
      items: [
        { text: "Templates filled in from values", bucket: 0 },
        { text: "Releases with a revision history", bucket: 0 },
        { text: "Charts from a repository", bucket: 0 },
        { text: "Overlays that patch a plain base", bucket: 1 },
        { text: "Built into kubectl (`-k`)", bucket: 1 },
        { text: "`configMapGenerator`", bucket: 1 },
      ],
      explain: "Helm packages and versions apps; Kustomize customizes plain YAML per environment.",
    },
    {
      id: "09-fc-helm-all",
      type: "flashcard",
      prompt: "List Helm releases in every namespace",
      back: "`helm list -A`",
    },
    {
      id: "09-written-overlay",
      type: "written",
      prompt: `Task: \`base/\` has a Deployment \`api\` (image \`ghcr.io/acme/api:2.1.0\`) and a Service. Create \`overlays/prod\` that deploys them to \`${NS}\` with names prefixed \`prod-\`, 3 replicas and image tag 2.2.0, then apply it. Give the files, commands and a check.`,
      seconds: 300,
      model: `\`overlays/prod/kustomization.yaml\`: \`namespace: ${NS}\`, \`namePrefix: prod-\`, \`resources: [../../base]\`, \`images: [{name: ghcr.io/acme/api, newTag: 2.2.0}]\`, \`patches: [{path: replicas.yaml}]\`. \`replicas.yaml\` is \`apiVersion: apps/v1\`, \`kind: Deployment\`, \`metadata.name: api\` (the base name, before the prefix), \`spec.replicas: 3\`. Check with \`k kustomize overlays/prod\`, then \`k apply -k overlays/prod\`, and \`k -n ${NS} get deploy prod-api -o wide\` shows 3/3 and the 2.2.0 image.`,
      keyPoints: [
        "kustomization.yaml with resources pointing at the base, namespace shop and namePrefix prod-",
        "images entry with name ghcr.io/acme/api and newTag 2.2.0",
        "A patch on Deployment api (base name) setting replicas: 3",
        "Renders with k kustomize and applies with k apply -k, then checks prod-api",
      ],
    },
  ],
};

export default level;
