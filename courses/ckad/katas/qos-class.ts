import type { Kata } from "questie/authoring";

const kata: Kata = {
  id: "qos-class",
  title: "Which QoS class?",
  difficulty: "medium",
  statement: `Write \`qosClass(pod)\` that returns the QoS class Kubernetes gives a pod: \`"Guaranteed"\`, \`"Burstable"\` or \`"BestEffort"\`.

Look only at \`cpu\` and \`memory\`, in **every** container, init containers included. Quantities are strings; compare them as written.

1. If a container sets a **limit** but no **request** for a resource, the request defaults to the limit. Apply this first.
2. **Guaranteed**: every container has a cpu limit and a memory limit, and each request equals its limit.
3. **BestEffort**: no container has any cpu or memory request or limit.
4. **Burstable**: anything else.`,
  examples: [
    { input: `{ containers: [{ resources: { limits: { cpu: "500m", memory: "256Mi" } } }] }`, output: `"Guaranteed"`, note: "Requests default to the limits" },
    { input: `{ containers: [{ resources: { requests: { memory: "128Mi" } } }] }`, output: `"Burstable"` },
    { input: `{ containers: [{}] }`, output: `"BestEffort"` },
  ],
  starter: `type Res = { cpu?: string; memory?: string };
type Container = { resources?: { requests?: Res; limits?: Res } };
type Pod = { containers: Container[]; initContainers?: Container[] };

function qosClass(pod: Pod): "Guaranteed" | "Burstable" | "BestEffort" {
  // your code
  return "BestEffort";
}
`,
  solution: `type Res = { cpu?: string; memory?: string };
type Container = { resources?: { requests?: Res; limits?: Res } };
type Pod = { containers: Container[]; initContainers?: Container[] };

function qosClass(pod: Pod): "Guaranteed" | "Burstable" | "BestEffort" {
  const all = [...(pod.initContainers ?? []), ...pod.containers];
  let any = false;
  let guaranteed = true;
  for (const c of all) {
    const req = c.resources?.requests ?? {};
    const lim = c.resources?.limits ?? {};
    for (const r of ["cpu", "memory"] as const) {
      const limit = lim[r];
      const request = req[r] ?? limit;
      if (request !== undefined || limit !== undefined) any = true;
      if (limit === undefined || request !== limit) guaranteed = false;
    }
  }
  if (!any) return "BestEffort";
  return guaranteed ? "Guaranteed" : "Burstable";
}
`,
  complexity: "**O(c)** in the number of containers. Check a live pod with `kubectl get pod web -o jsonpath='{.status.qosClass}'`.",
  tests: [
    { name: "Limits only", code: `return eq(qosClass({ containers: [{ resources: { limits: { cpu: "500m", memory: "256Mi" } } }] }), "Guaranteed")` },
    { name: "Memory request only", code: `return eq(qosClass({ containers: [{ resources: { requests: { memory: "128Mi" } } }] }), "Burstable")` },
    { name: "Nothing set", code: `return eq(qosClass({ containers: [{}] }), "BestEffort")` },
  ],
  hidden: [
    { name: "Request below limit", code: `return eq(qosClass({ containers: [{ resources: { requests: { cpu: "250m", memory: "256Mi" }, limits: { cpu: "500m", memory: "256Mi" } } }] }), "Burstable")` },
    { name: "Missing cpu limit", code: `return eq(qosClass({ containers: [{ resources: { limits: { memory: "256Mi" } } }] }), "Burstable")` },
    { name: "One bare sidecar", code: `return eq(qosClass({ containers: [{ resources: { limits: { cpu: "1", memory: "1Gi" } } }, {}] }), "Burstable")` },
    { name: "Init container counts", code: `return eq(qosClass({ initContainers: [{ resources: { requests: { cpu: "100m" } } }], containers: [{}] }), "Burstable")` },
    { name: "All containers equal", code: `return eq(qosClass({ initContainers: [{ resources: { limits: { cpu: "100m", memory: "64Mi" } } }], containers: [{ resources: { requests: { cpu: "1", memory: "1Gi" }, limits: { cpu: "1", memory: "1Gi" } } }] }), "Guaranteed")` },
  ],
};

export default kata;
