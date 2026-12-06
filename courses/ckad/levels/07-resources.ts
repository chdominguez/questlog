import type { Level } from "questie/authoring";
import { hl } from "questie/authoring";
import { API_IMAGE, NS } from "../samples";

// Objectives: set requests and limits and say which one the scheduler uses and which one is enforced; read
// quantities (m, Mi vs M); pick a pod's QoS class; tell OOMKilled from CPU throttling; write a ResourceQuota and
// a LimitRange and predict whether a pod is admitted.

const RES = `containers:
- name: api
  image: ${API_IMAGE}
  resources:
    requests:
      cpu: 250m
      memory: 128Mi
    limits:
      cpu: 500m
      memory: 256Mi`;

const QUANTITIES = `cpu: "1"       1000m, one core
cpu: 250m      a quarter core
memory: 128Mi  128 × 1024² bytes
memory: 128M   128 × 1000² bytes
memory: 256m   0.256 bytes (!)`;

const OOM = `$ k get po -l app=api
NAME        READY  STATUS     RESTARTS
api-7d9f-x  0/1    OOMKilled  3

$ k describe po api-7d9f-x
    Last State:  Terminated
      Reason:    OOMKilled
      Exit Code: 137`;

const QUOTA = `apiVersion: v1
kind: ResourceQuota
metadata:
  name: compute
  namespace: ${NS}
spec:
  hard:
    requests.cpu: "2"
    requests.memory: 2Gi
    limits.memory: 4Gi
    pods: "10"`;

const LIMITRANGE = `apiVersion: v1
kind: LimitRange
metadata:
  name: defaults
  namespace: ${NS}
spec:
  limits:
  - type: Container
    defaultRequest:
      cpu: 100m
      memory: 128Mi
    default:
      cpu: 500m
      memory: 256Mi
    max:
      memory: 1Gi`;

const KIND = `k create quota compute \\
  --hard=requests.cpu=2,pods=10
k run bare --image=busybox:1.36 \\
  -- sleep 3600
k describe quota compute
k get po bare \\
  -o jsonpath='{.status.qosClass}'`;

const level: Level = {
  id: "07-resources",
  order: 7,
  title: "Requests, limits and quotas",
  theory: [
    {
      title: "Requests place, limits cap",
      tip: "Pending with \"Insufficient memory\" is about requests, never about usage.",
      sources: [{ title: "Resource Management for Pods and Containers", url: "https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/" }],
      blocks: [
        { kind: "code", lang: "yaml", src: RES, title: "Per container", highlight: hl(RES, "requests:", "limits:") },
        {
          kind: "md",
          text: `- **requests**: what the scheduler reserves. A pod only lands on a node whose free allocatable capacity covers the sum of its containers' requests; otherwise it stays **Pending** (\`0/3 nodes are available: 3 Insufficient cpu\`).
- **limits**: what the container may use at most, enforced on the node.
- \`k set resources deploy/api --requests=cpu=250m,memory=128Mi --limits=cpu=500m,memory=256Mi\` sets both without editing YAML.`,
        },
      ],
    },
    {
      title: "Reading quantities",
      tip: "Memory `m` is milli, not mega.",
      sources: [{ title: "Resource units in Kubernetes", url: "https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#resource-units-in-kubernetes" }],
      blocks: [
        { kind: "code", lang: "text", src: QUANTITIES, title: "Same digits, different sizes", highlight: hl(QUANTITIES, "256m") },
        {
          kind: "md",
          text: `- CPU is in cores: \`1\` = \`1000m\`. \`0.5\` and \`500m\` mean the same.
- Memory is in bytes. \`k M G T\` are powers of 1000; \`Ki Mi Gi Ti\` are powers of 1024. \`1Gi\` is about 7% more than \`1G\`.
- Suffixes are case-sensitive: \`k\` (not \`K\`), \`Mi\` (not \`mi\`).`,
        },
        {
          kind: "practice",
          challenge: {
            id: "07-p-units",
            type: "quiz",
            prompt: "Which one is the most memory?",
            options: ["`1Gi`", "`1G`", "`1000Mi`", "`1000M`"],
            answer: 0,
          },
        },
      ],
    },
    {
      title: "QoS classes",
      tip: "Set only limits and the requests copy them: that pod is Guaranteed.",
      sources: [{ title: "Pod Quality of Service Classes", url: "https://kubernetes.io/docs/concepts/workloads/pods/pod-qos/" }],
      blocks: [
        {
          kind: "md",
          text: `| Class | When | Evicted under node pressure |
|---|---|---|
| **Guaranteed** | Every container has cpu and memory limits, and requests equal limits | Last |
| **Burstable** | At least one container has a cpu or memory request or limit, but not Guaranteed | Middle |
| **BestEffort** | No container has any cpu or memory request or limit | First |

- Only cpu and memory count, in **all** containers, init containers included.
- A limit with no request gets a request equal to the limit before the class is computed.
- Read it: \`k get po api -o jsonpath='{.status.qosClass}'\`.`,
        },
      ],
    },
    {
      title: "Over the limit: killed or slowed",
      tip: "Memory over the limit kills the container; CPU over the limit only slows it down.",
      sources: [{ title: "Assign Memory Resources", url: "https://kubernetes.io/docs/tasks/configure-pod-container/assign-memory-resource/" }],
      blocks: [
        { kind: "code", lang: "text", src: OOM, title: "A memory limit too low", highlight: hl(OOM, "Reason", "137") },
        {
          kind: "md",
          text: `- **Memory**: a container that goes over its limit is killed by the kernel (**OOMKilled**, exit code 137) and restarted. Repeated kills end in CrashLoopBackOff.
- **CPU**: a container is never killed for CPU; it is **throttled** to its limit and gets slower.
- Fix an OOMKill by raising the memory limit in the Deployment (or fixing the leak), not by restarting the pod.
- Since Kubernetes 1.35, a running pod's cpu and memory can also be resized in place (the \`resize\` subresource); changing the Deployment template is still the usual exam move.`,
        },
      ],
    },
    {
      title: "ResourceQuota: a budget per namespace",
      tip: "Quota on requests.cpu means every new pod must say its cpu request.",
      sources: [{ title: "Resource Quotas", url: "https://kubernetes.io/docs/concepts/policy/resource-quotas/" }],
      blocks: [
        { kind: "code", lang: "yaml", src: QUOTA, title: "Totals for all pods in shop", highlight: hl(QUOTA, "requests.cpu", "pods:") },
        {
          kind: "md",
          text: `- The sums of all pods' requests and limits in the namespace may not go over \`hard\`. Object counts work too (\`pods\`, \`services\`, \`configmaps\`).
- When a quota covers \`requests.cpu\` (or memory, or limits), a pod that doesn't set that value is **rejected** at admission, unless a LimitRange fills it in.
- Imperative: \`k create quota compute --hard=requests.cpu=2,requests.memory=2Gi,pods=10\`. \`k describe quota\` shows used vs hard.`,
        },
      ],
    },
    {
      title: "LimitRange: defaults and bounds",
      tip: "`default` is the default limit; `defaultRequest` is the default request.",
      sources: [{ title: "Limit Ranges", url: "https://kubernetes.io/docs/concepts/policy/limit-range/" }],
      blocks: [
        { kind: "code", lang: "yaml", src: LIMITRANGE, title: "Fill in what containers leave out", highlight: hl(LIMITRANGE, "defaultRequest", "default:", "max:") },
        {
          kind: "md",
          text: `- At admission, containers without requests or limits get these defaults, then \`min\`/\`max\` are checked: a container asking for 2Gi here is rejected.
- It only acts when pods are created. Existing pods keep what they have.
- There is no \`k create\` for LimitRange: copy the YAML from the docs page.`,
        },
      ],
    },
    {
      title: "Try it on kind",
      blocks: [
        { kind: "code", lang: "bash", src: KIND, title: "Quota without defaults" },
        { kind: "md", text: "The `bare` pod is rejected: the quota covers `requests.cpu` and the pod sets none. Apply the LimitRange above, run it again, and its QoS class is Burstable." },
      ],
    },
  ],
  challenges: [
    {
      id: "07-scheduler-uses",
      type: "quiz",
      prompt: "When the scheduler picks a node for a pod, what does it compare with the node's free capacity?",
      options: ["The pod's requests", "The pod's limits", "The pod's measured usage", "The larger of requests and limits"],
      answer: 0,
      explain: "Scheduling reserves requests. Limits are only enforced on the node after the pod runs, and usage isn't known before it starts.",
    },
    {
      id: "07-quantity-match",
      type: "match",
      prompt: "Match each value to what it means.",
      pairs: [
        { left: "`cpu: 500m`", right: "Half a core" },
        { left: "`memory: 128Mi`", right: "134,217,728 bytes" },
        { left: "`memory: 128M`", right: "128,000,000 bytes" },
        { left: "`memory: 256m`", right: "0.256 bytes" },
      ],
      explain: "`Mi` is 1024², `M` is 1000², and a lowercase `m` is milli for memory too.",
    },
    {
      id: "07-milli-bug",
      type: "bug",
      prompt: "The container should be capped at 256 mebibytes of memory and half a core. Which line is wrong?",
      lang: "yaml",
      lines: [
        "resources:",
        "  requests:",
        "    cpu: 250m",
        "    memory: 128Mi",
        "  limits:",
        "    cpu: 500m",
        "    memory: 256m",
      ],
      answer: 6,
      explain: "`256m` is 0.256 bytes: the API accepts it, but no process fits in that limit. 256 mebibytes is `256Mi`. `500m` is right for CPU.",
    },
    { id: "07-kata-quantity", type: "kata", prompt: "Parse a resource quantity", kataId: "parse-quantity" },
    {
      id: "07-qos-sort",
      type: "sort",
      prompt: "Which QoS class does each pod get? (One container each unless stated.)",
      buckets: ["Guaranteed", "Burstable", "BestEffort"],
      items: [
        { text: "limits cpu 500m, memory 256Mi; no requests", bucket: 0 },
        { text: "requests = limits for cpu and memory", bucket: 0 },
        { text: "requests memory 128Mi only", bucket: 1 },
        { text: "requests cpu 250m, limits cpu 500m and memory 256Mi", bucket: 1 },
        { text: "no resources at all", bucket: 2 },
        { text: "two containers, neither sets resources", bucket: 2 },
      ],
      explain: "Missing requests copy the limits. Anything set but not equal everywhere is Burstable; nothing set anywhere is BestEffort.",
    },
    { id: "07-kata-qos", type: "kata", prompt: "Which QoS class?", kataId: "qos-class" },
    {
      id: "07-over-limit",
      type: "quiz",
      prompt: "A container goes over its memory limit, and another one goes over its CPU limit. What happens?",
      options: [
        "Memory: OOMKilled and restarted. CPU: throttled",
        "Both are OOMKilled and restarted",
        "Memory: throttled. CPU: killed with exit code 137",
        "Both pods are evicted to another node",
      ],
      answer: 0,
      explain: "Memory can't be taken back, so the kernel kills the process (exit 137). CPU time can be withheld, so the container just runs slower.",
    },
    {
      id: "07-quota-cloze",
      type: "cloze",
      prompt: "Limit `shop` to 2 CPUs of requests and 10 pods.",
      lang: "bash",
      text: "k create {{1}} compute --{{2}}=requests.cpu=2,pods=10",
      blanks: [{ answers: ["quota", "resourcequota"] }, { answers: ["hard"] }],
    },
    {
      id: "07-quota-no-defaults",
      type: "quiz",
      prompt: "`shop` has a ResourceQuota on `requests.cpu` and no LimitRange. You run `k run tmp --image=busybox:1.36 -- sleep 60` with no resources. What happens?",
      options: [
        "The API server rejects the pod",
        "The pod runs as BestEffort",
        "The pod stays Pending",
        "The pod gets a cpu request of 0",
      ],
      answer: 0,
      explain: "The quota admission check needs every new pod to state `requests.cpu`. A LimitRange with `defaultRequest` would fill it in and let the pod through.",
    },
    {
      id: "07-written-limitrange",
      type: "written",
      prompt: `Task: in \`${NS}\`, containers that don't set resources must get a request of 100m CPU and 128Mi memory and a limit of 500m CPU and 256Mi memory. Write the object and say how you check it.`,
      seconds: 240,
      model: `A LimitRange: \`apiVersion: v1\`, \`kind: LimitRange\`, \`metadata: {name: defaults, namespace: ${NS}}\`, \`spec.limits\` with one item \`type: Container\`, \`defaultRequest: {cpu: 100m, memory: 128Mi}\` and \`default: {cpu: 500m, memory: 256Mi}\`. Apply it, then \`k -n ${NS} run check --image=busybox:1.36 -- sleep 3600\` and \`k -n ${NS} get po check -o yaml | grep -A6 resources\` shows the filled-in values. Existing pods don't change.`,
      keyPoints: [
        "Uses a LimitRange (not a ResourceQuota) in namespace shop",
        "type: Container with defaultRequest for the requests and default for the limits",
        "Correct units: 100m, 128Mi, 500m, 256Mi",
        "Verifies on a newly created pod, noting existing pods are unaffected",
      ],
    },
  ],
};

export default level;
