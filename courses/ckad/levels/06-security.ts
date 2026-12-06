import type { Level } from "questie/authoring";
import { hl } from "questie/authoring";
import { API_IMAGE, NS } from "../samples";

// Objectives: write a securityContext at pod and container level and predict which one wins; create a
// ServiceAccount, run a workload as it and turn off token automount; grant namespaced access with a Role and a
// RoleBinding (imperative and YAML, right apiGroups); check access with `kubectl auth can-i --as`; order a request
// through authentication, authorization and admission.

const SECCTX = `apiVersion: v1
kind: Pod
metadata:
  name: api
spec:
  securityContext:
    runAsUser: 1000
    runAsNonRoot: true
    fsGroup: 2000
  containers:
  - name: api
    image: ${API_IMAGE}
    securityContext:
      allowPrivilegeEscalation: false
      readOnlyRootFilesystem: true
      capabilities:
        drop: ["ALL"]`;

const SA = `k create sa api-sa
k set serviceaccount deploy/api api-sa
k create token api-sa`;

const SA_YAML = `spec:
  template:
    spec:
      serviceAccountName: api-sa
      automountServiceAccountToken: false`;

const RBAC = `k create role pod-reader \\
  --verb=get,list,watch \\
  --resource=pods
k create rolebinding api-reads-pods \\
  --role=pod-reader \\
  --serviceaccount=${NS}:api-sa
k auth can-i list pods \\
  --as=system:serviceaccount:${NS}:api-sa`;

const ROLE = `apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: deploy-reader
  namespace: ${NS}
rules:
- apiGroups: ["apps"]
  resources: ["deployments"]
  verbs: ["get", "list", "watch"]`;

const PIPELINE = `flowchart LR
  K[kubectl] --> N[Authentication] --> Z[Authorization: RBAC] --> M[Mutating admission] --> V[Validating admission] --> E[(etcd)]`;

const KIND = `k create sa api-sa
k create role pod-reader \\
  --verb=get,list --resource=pods
k create rolebinding api-reads-pods \\
  --role=pod-reader \\
  --serviceaccount=${NS}:api-sa
k auth can-i list pods \\
  --as=system:serviceaccount:${NS}:api-sa
k auth can-i delete pods \\
  --as=system:serviceaccount:${NS}:api-sa`;

const level: Level = {
  id: "06-security",
  order: 6,
  title: "Security contexts, ServiceAccounts and RBAC",
  theory: [
    {
      title: "securityContext: pod and container",
      tip: "When both levels set the same field, the container wins.",
      sources: [{ title: "Configure a security context", url: "https://kubernetes.io/docs/tasks/configure-pod-container/security-context/" }],
      blocks: [
        { kind: "code", lang: "yaml", src: SECCTX, title: "Run as a non-root user, read-only", highlight: hl(SECCTX, "runAsUser", "readOnlyRootFilesystem", "drop") },
        {
          kind: "md",
          text: `- **Pod level** (\`spec.securityContext\`) applies to every container: \`runAsUser\`, \`runAsGroup\`, \`runAsNonRoot\`, plus pod-only fields like \`fsGroup\` (group owner of mounted volumes) and \`sysctls\`.
- **Container level** (\`containers[].securityContext\`) overrides the overlapping fields and has container-only ones: \`capabilities\`, \`allowPrivilegeEscalation\`, \`readOnlyRootFilesystem\`, \`privileged\`.
- \`capabilities\` lives **only** in the container. Putting it under the pod's \`securityContext\` is an unknown field.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "06-p-level",
            type: "sort",
            prompt: "Where can each field go?",
            buckets: ["Pod securityContext only", "Container securityContext only"],
            items: [
              { text: "`fsGroup`", bucket: 0 },
              { text: "`sysctls`", bucket: 0 },
              { text: "`capabilities`", bucket: 1 },
              { text: "`readOnlyRootFilesystem`", bucket: 1 },
              { text: "`allowPrivilegeEscalation`", bucket: 1 },
            ],
          },
        },
      ],
    },
    {
      title: "ServiceAccounts: who the pod is",
      tip: "Change the Deployment, not the pod: a pod's ServiceAccount can't change after it starts.",
      sources: [
        { title: "Configure Service Accounts for Pods", url: "https://kubernetes.io/docs/tasks/configure-pod-container/configure-service-account/" },
        { title: "Service Accounts", url: "https://kubernetes.io/docs/concepts/security/service-accounts/" },
      ],
      blocks: [
        { kind: "code", lang: "bash", src: SA, title: "Create, assign, get a token", highlight: hl(SA, "set serviceaccount") },
        { kind: "code", lang: "yaml", src: SA_YAML, title: "In the Deployment template", highlight: hl(SA_YAML, "serviceAccountName", "automount") },
        {
          kind: "md",
          text: `- Every namespace has a \`default\` ServiceAccount; a pod without \`serviceAccountName\` uses it.
- The kubelet mounts a short-lived API token at \`/var/run/secrets/kubernetes.io/serviceaccount\`. A pod that never talks to the API should set \`automountServiceAccountToken: false\` (on the pod or on the ServiceAccount; the pod's setting wins).
- \`k create token api-sa\` prints a token for testing.`,
        },
      ],
    },
    {
      title: "Role + RoleBinding",
      tip: "Deployments live in the `apps` group; pods, services and configmaps in the core group `\"\"`.",
      sources: [{ title: "Using RBAC Authorization", url: "https://kubernetes.io/docs/reference/access-authn-authz/rbac/" }],
      blocks: [
        { kind: "code", lang: "bash", src: RBAC, title: "Grant, then check", highlight: hl(RBAC, "--serviceaccount", "--as=") },
        { kind: "code", lang: "yaml", src: ROLE, title: "The same idea in YAML", highlight: hl(ROLE, "apiGroups") },
        {
          kind: "md",
          text: `- A **Role** lists verbs on resources in one namespace. A **RoleBinding** gives it to users, groups or ServiceAccounts in that namespace.
- **ClusterRole** + **ClusterRoleBinding** are cluster-wide. A RoleBinding may also point at a ClusterRole: the permissions then apply only in the binding's namespace.
- Read-only is \`get, list, watch\`. Find a resource's group in the APIVERSION column of \`k api-resources\`.
- A ServiceAccount's user name is \`system:serviceaccount:<namespace>:<name>\`.`,
        },
        {
          kind: "drill",
          pairs: [
            { left: "`pods`", right: "`\"\"` (core)" },
            { left: "`deployments`", right: "`apps`" },
            { left: "`jobs`", right: "`batch`" },
            { left: "`networkpolicies`", right: "`networking.k8s.io`" },
            { left: "`roles`", right: "`rbac.authorization.k8s.io`" },
          ],
        },
      ],
    },
    {
      title: "Authentication, authorization, admission",
      tip: "RBAC says who may; admission says what's allowed in.",
      sources: [{ title: "Controlling Access to the Kubernetes API", url: "https://kubernetes.io/docs/concepts/security/controlling-access/" }],
      blocks: [
        { kind: "mermaid", src: PIPELINE, caption: "Every write request takes this path" },
        {
          kind: "md",
          text: `1. **Authentication**: who are you (certificate, token)?
2. **Authorization**: may you do this verb on this resource (RBAC)? A \`403 Forbidden\` comes from here.
3. **Admission**: mutating controllers may change the object (e.g. LimitRange adds defaults), then validating ones may reject it (e.g. ResourceQuota, Pod Security).
4. Only then is the object stored.`,
        },
      ],
    },
    {
      title: "Try it on kind",
      blocks: [
        { kind: "code", lang: "bash", src: KIND, title: "Grant a little, check a lot" },
        { kind: "md", text: "The first `can-i` prints `yes`, the second `no`. Then add `--as=system:serviceaccount:shop:default` to see what a pod with no ServiceAccount gets." },
      ],
    },
  ],
  challenges: [
    {
      id: "06-run-as-wins",
      type: "quiz",
      prompt: "The pod's `securityContext` sets `runAsUser: 1000` and the container's sets `runAsUser: 2000`. Which user does the container run as?",
      options: ["2000", "1000", "0 (root)", "The pod is rejected"],
      answer: 0,
      explain: "Overlapping fields set in the container override the pod-level value for that container. Other containers still get 1000.",
    },
    {
      id: "06-role-group-bug",
      type: "bug",
      prompt: "This Role should let its subjects read Deployments in `shop`. Which line is wrong?",
      lang: "yaml",
      lines: [
        "kind: Role",
        "metadata:",
        "  name: deploy-reader",
        `  namespace: ${NS}`,
        "rules:",
        "- apiGroups: [\"\"]",
        "  resources: [\"deployments\"]",
        "  verbs: [\"get\", \"list\", \"watch\"]",
      ],
      answer: 5,
      explain: "Deployments are in the `apps` group. With `\"\"` (core) the rule matches nothing, so `auth can-i get deployments` still says no.",
    },
    {
      id: "06-rolebinding-cloze",
      type: "cloze",
      prompt: "Bind Role `pod-reader` to ServiceAccount `api-sa` in `shop`.",
      lang: "bash",
      text: `k create rolebinding api-reads-pods --{{1}}=pod-reader --{{2}}=${NS}:api-sa`,
      blanks: [{ answers: ["role"] }, { answers: ["serviceaccount"] }],
    },
    {
      id: "06-can-i-as",
      type: "quiz",
      prompt: "Check whether ServiceAccount `api-sa` in `shop` may list pods. What goes after `--as=`?",
      options: [
        "`system:serviceaccount:shop:api-sa`",
        "`serviceaccount:shop:api-sa`",
        "`shop:api-sa`",
        "`system:serviceaccount:api-sa`",
      ],
      answer: 0,
      explain: "ServiceAccounts authenticate as `system:serviceaccount:<namespace>:<name>`. The `shop:api-sa` form is only for `--serviceaccount` on `create rolebinding`.",
    },
    {
      id: "06-request-path",
      type: "order",
      prompt: "Order what happens to `k apply -f pod.yaml` in the API server.",
      steps: ["Authentication", "Authorization (RBAC)", "Mutating admission", "Validating admission", "Stored in etcd"],
      explain: "Who you are, then whether you may, then admission may change the object (defaults) before validators can reject it. Only an admitted object is stored.",
    },
    {
      id: "06-clusterrole-binding",
      type: "multi",
      style: "truefalse",
      prompt: "A RoleBinding in `shop` can reference a ClusterRole; its permissions then apply only in `shop`.",
      options: ["True", "False"],
      answers: [0],
      explain: "This is how one ClusterRole (like `view` or `edit`) is reused across namespaces without granting cluster-wide access.",
    },
    {
      id: "06-no-token",
      type: "quiz",
      prompt: "Pods of `web` never call the Kubernetes API. How do you stop them from getting an API token?",
      options: [
        "`automountServiceAccountToken: false` in the pod template",
        "`serviceAccountName: \"\"` in the pod template",
        "Delete the `default` ServiceAccount",
        "Set `readOnlyRootFilesystem: true`",
      ],
      answer: 0,
      explain: "An empty `serviceAccountName` still means `default`, and a deleted `default` ServiceAccount is recreated. A read-only root filesystem doesn't affect the token mount.",
    },
    {
      id: "06-fc-token",
      type: "flashcard",
      prompt: "Print an API token for ServiceAccount `api-sa`",
      back: "`k create token api-sa`",
    },
    {
      id: "06-written-reporter",
      type: "written",
      prompt: `Task: in \`${NS}\`, create a ServiceAccount \`reporter\` that may only get and list ConfigMaps in \`${NS}\`, and make Deployment \`api\` run as it. Give your commands and how you check.`,
      seconds: 240,
      model: `\`k -n ${NS} create sa reporter\`, then \`k -n ${NS} create role cm-reader --verb=get,list --resource=configmaps\` and \`k -n ${NS} create rolebinding reporter-cm --role=cm-reader --serviceaccount=${NS}:reporter\`. Assign it with \`k -n ${NS} set serviceaccount deploy/api reporter\`, which rolls out new pods. Check: \`k -n ${NS} auth can-i list configmaps --as=system:serviceaccount:${NS}:reporter\` says yes, the same for \`delete configmaps\` or \`list secrets\` says no, and \`k -n ${NS} get po -l app=api -o yaml | grep serviceAccountName\` shows reporter.`,
      keyPoints: [
        "Creates the ServiceAccount in shop",
        "Role with only get and list on configmaps, bound with a RoleBinding (not cluster-wide)",
        "Sets serviceAccountName on the Deployment template (set serviceaccount or edit), not on a running pod",
        "Verifies with auth can-i --as=system:serviceaccount:shop:reporter, including a denied verb",
      ],
    },
  ],
};

export default level;
