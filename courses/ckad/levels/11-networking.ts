import type { FlowStep, Level } from "questie/authoring";
import { hl } from "questie/authoring";
import { BUSYBOX, NS, WEB_IMAGE } from "../samples";

// Objectives: choose a Service type and write a Service whose selector and targetPort reach the pods;
// troubleshoot a Service with no endpoints; call a Service by DNS name from another namespace; write an Ingress
// rule with ingressClassName and pathType; write NetworkPolicies (default deny, allow from pods or namespaces,
// DNS egress) and tell one from-item from two.

const EXPOSE = `k expose deploy api --port=80 \\
  --target-port=8080
k create svc nodeport web \\
  --tcp=80:80 --node-port=30080`;

const SERVICE = `apiVersion: v1
kind: Service
metadata:
  name: api
  namespace: ${NS}
spec:
  type: ClusterIP
  selector:
    app: api
  ports:
  - port: 80
    targetPort: 8080`;

const FLOW_CALL: FlowStep[] = [
  {
    from: "web pod", to: "CoreDNS", label: `A? api.${NS}`, lang: "text",
    data: `api.${NS}.svc.cluster.local.  IN  A`,
    note: `The pod's \`/etc/resolv.conf\` search list turns \`api.${NS}\` into the full name.`,
  },
  {
    from: "CoreDNS", to: "web pod", label: "A 10.96.120.15", lang: "text",
    data: `api.${NS}.svc.cluster.local.  30  IN  A  10.96.120.15`,
    note: "The answer is the Service's ClusterIP, not a pod IP.",
  },
  {
    from: "web pod", to: "Service api", label: "GET / → 10.96.120.15:80", lang: "http",
    data: `GET / HTTP/1.1
Host: api.${NS}`,
  },
  {
    from: "Service api", to: "api pod", label: "→ 10.244.1.7:8080", lang: "text",
    data: `EndpointSlice api-x7k2p
  10.244.1.7:8080  ready
  10.244.2.4:8080  ready`,
    note: "kube-proxy rewrites the ClusterIP to one ready pod from the EndpointSlices, on the **targetPort**.",
  },
];

const ENDPOINTS = `k get endpointslices \\
  -l kubernetes.io/service-name=api
k describe svc api | grep -i endpoints
k get po -l app=api --show-labels`;

const INGRESS = `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: shop
  namespace: ${NS}
spec:
  ingressClassName: nginx
  rules:
  - host: shop.example.com
    http:
      paths:
      - path: /api
        pathType: Prefix
        backend:
          service:
            name: api
            port:
              number: 80`;

const INGRESS_CMD = `k create ingress shop --class=nginx \\
  --rule="shop.example.com/api*=api:80"`;

const DENY = `apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny-ingress
  namespace: ${NS}
spec:
  podSelector: {}
  policyTypes:
  - Ingress`;

const ALLOW = `apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: api-from-web
  namespace: ${NS}
spec:
  podSelector:
    matchLabels:
      app: api
  policyTypes:
  - Ingress
  ingress:
  - from:
    - podSelector:
        matchLabels:
          app: web
    ports:
    - port: 8080`;

const AND_OR = `# AND: app=web pods in team=frontend
- from:
  - namespaceSelector:
      matchLabels:
        team: frontend
    podSelector:
      matchLabels:
        app: web
# OR: any pod in team=frontend,
# or app=web pods in this namespace
- from:
  - namespaceSelector:
      matchLabels:
        team: frontend
  - podSelector:
      matchLabels:
        app: web`;

const DNS_EGRESS = `egress:
- to:
  - namespaceSelector: {}
    podSelector:
      matchLabels:
        k8s-app: kube-dns
  ports:
  - port: 53
    protocol: UDP
  - port: 53
    protocol: TCP`;

const KIND = `k create deploy api --image=${WEB_IMAGE}
k expose deploy api --port=80
k run tmp --rm -it --restart=Never \\
  --image=${BUSYBOX} -- \\
  wget -qO- -T2 api.${NS}`;

const level: Level = {
  id: "11-networking",
  order: 11,
  title: "Services, Ingress and NetworkPolicy",
  theory: [
    {
      title: "Four Service types",
      tip: "Inside the cluster, ClusterIP is all you need.",
      sources: [{ title: "Service", url: "https://kubernetes.io/docs/concepts/services-networking/service/" }],
      blocks: [
        {
          kind: "md",
          text: `| Type | Reachable from |
|---|---|
| \`ClusterIP\` (default) | Inside the cluster, on a virtual IP |
| \`NodePort\` | Every node's IP on a port in 30000–32767, plus a ClusterIP |
| \`LoadBalancer\` | A cloud load balancer, plus a NodePort and a ClusterIP |
| \`ExternalName\` | A DNS CNAME to an outside name; no proxying |

\`clusterIP: None\` makes a **headless** Service: DNS returns the pod IPs directly.`,
        },
        {
          kind: "drill",
          pairs: [
            { left: "`ClusterIP`", right: "Virtual IP inside the cluster" },
            { left: "`NodePort`", right: "Port 30000–32767 on every node" },
            { left: "`LoadBalancer`", right: "Cloud load balancer" },
            { left: "`ExternalName`", right: "CNAME to an outside name" },
            { left: "`clusterIP: None`", right: "DNS returns pod IPs" },
          ],
        },
        { kind: "code", lang: "bash", src: EXPOSE, title: "Create them imperatively", highlight: hl(EXPOSE, "--target-port") },
      ],
    },
    {
      title: "Selector finds pods, targetPort finds the app",
      tip: "`port` is what clients call; `targetPort` is where the container listens.",
      sources: [{ title: "Service", url: "https://kubernetes.io/docs/concepts/services-networking/service/" }],
      blocks: [
        { kind: "code", lang: "yaml", src: SERVICE, title: "api.yaml", highlight: hl(SERVICE, "app: api", "targetPort") },
        { kind: "flow", actors: ["web pod", "CoreDNS", "Service api", "api pod"], steps: FLOW_CALL, caption: `web calls http://api.${NS}` },
      ],
    },
    {
      title: "No endpoints, no traffic",
      tip: "No ready endpoints means the selector matches no Ready pod.",
      sources: [
        { title: "EndpointSlices", url: "https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/" },
        { title: "Debug Services", url: "https://kubernetes.io/docs/tasks/debug/debug-application/debug-service/" },
      ],
      blocks: [
        { kind: "code", lang: "bash", src: ENDPOINTS, title: "Where is the traffic going?", highlight: hl(ENDPOINTS, "service-name") },
        {
          kind: "md",
          text: `The control plane keeps an **EndpointSlice** per Service with the IPs of the pods that match its selector. Each endpoint carries a \`ready\` condition, and only **Ready** ones get traffic.

- Empty: compare the selector with \`--show-labels\` (a typo, \`app: API\`, a missing label), then check the pods' readiness.
- Listed, but connections fail: the \`targetPort\` doesn't match the container's port.
- The older \`Endpoints\` API is deprecated since 1.33; \`k get endpoints\` still works but warns.`,
        },
      ],
    },
    {
      title: "DNS names",
      tip: "Across namespaces, add the namespace: `api.shop`.",
      sources: [{ title: "DNS for Services and Pods", url: "https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/" }],
      blocks: [
        {
          kind: "md",
          text: `| Caller is in | Name that works |
|---|---|
| \`${NS}\` | \`api\` |
| any namespace | \`api.${NS}\` |
| any namespace | \`api.${NS}.svc.cluster.local\` |

The short name \`api\` resolves in the **caller's** namespace. From \`default\` it looks for \`api.default\`.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "11-p-dns",
            type: "quiz",
            prompt: `A pod in \`default\` runs \`wget -qO- api\`, and \`api\` lives in \`${NS}\`. What happens?`,
            options: ["It looks up `api.default` and fails", `It reaches \`api.${NS}\``, "It reaches every Service named `api`"],
            answer: 0,
            explain: `The search list starts with the pod's own namespace. Use \`api.${NS}\`.`,
          },
        },
      ],
    },
    {
      title: "Ingress routes HTTP by host and path",
      tip: "A path ending in `*` in `k create ingress` means Prefix.",
      sources: [{ title: "Ingress", url: "https://kubernetes.io/docs/concepts/services-networking/ingress/" }],
      blocks: [
        { kind: "code", lang: "yaml", src: INGRESS, title: "shop.example.com/api → api:80", highlight: hl(INGRESS, "ingressClassName", "pathType") },
        { kind: "code", lang: "bash", src: INGRESS_CMD, title: "The same, imperatively" },
        {
          kind: "md",
          text: `- \`ingressClassName\` picks the controller that serves it. An Ingress without a running controller does nothing.
- \`pathType: Prefix\` matches by path element: \`/api\` matches \`/api\` and \`/api/orders\`, not \`/apiv2\`. \`Exact\` matches only \`/api\`. Paths are case-sensitive.
- The backend is a **Service** name and port, in the Ingress's namespace.
- The Ingress API is frozen and Gateway API is its successor, but the CKAD curriculum (v1.37) tests Ingress.`,
        },
      ],
    },
    {
      title: "NetworkPolicy: deny, then allow",
      tip: "Policies only add allowed traffic. There are no deny rules.",
      sources: [{ title: "Network Policies", url: "https://kubernetes.io/docs/concepts/services-networking/network-policies/" }],
      blocks: [
        { kind: "code", lang: "yaml", src: DENY, title: "Deny all ingress in shop", highlight: hl(DENY, "podSelector: {}") },
        { kind: "code", lang: "yaml", src: ALLOW, title: "Then let web reach api", highlight: hl(ALLOW, "app: web", "port: 8080") },
        {
          kind: "md",
          text: `- A pod selected by **any** policy for a direction (\`policyTypes\`) only gets the traffic some policy allows. Unselected pods allow everything.
- \`ports\` is the **pod's** port (8080), not the Service port: policies apply after the Service has picked a pod.
- The network plugin enforces policies. A plugin that ignores them accepts the object and blocks nothing, so test that the deny actually blocks.`,
        },
      ],
    },
    {
      title: "One from-item or two",
      tip: "Same dash: AND. Separate dashes: OR.",
      sources: [{ title: "Network Policies", url: "https://kubernetes.io/docs/concepts/services-networking/network-policies/#behavior-of-to-and-from-selectors" }],
      blocks: [
        { kind: "code", lang: "yaml", src: AND_OR, title: "The dash decides", highlight: hl(AND_OR, "# AND", "# OR") },
        { kind: "code", lang: "yaml", src: DNS_EGRESS, title: "Egress policy? Allow DNS", highlight: hl(DNS_EGRESS, "k8s-app: kube-dns") },
        {
          kind: "md",
          text: `Once a pod has an **Egress** policy, DNS is blocked too, and every call by name fails. Allow port 53 on **UDP and TCP** to the cluster DNS pods (label \`k8s-app: kube-dns\`). Each namespace has the label \`kubernetes.io/metadata.name: <name>\` to select it by name.`,
        },
      ],
    },
    {
      title: "Try it on kind",
      sources: [{ title: "kind: Ingress", url: "https://kind.sigs.k8s.io/docs/user/ingress/" }],
      blocks: [
        { kind: "code", lang: "bash", src: KIND, title: "Call a Service from a test pod" },
        {
          kind: "md",
          text: `Then apply the default-deny policy and call again: it should time out. If it still answers, your network plugin isn't enforcing policies. For Ingress, kind needs a controller; follow kind's Ingress guide.`,
        },
      ],
    },
  ],
  challenges: [
    {
      id: "11-type-internal",
      type: "quiz",
      prompt: "`api` must be reachable only by other pods in the cluster. Which Service type?",
      options: ["`ClusterIP`", "`NodePort`", "`LoadBalancer`", "`ExternalName`"],
      answer: 0,
      explain: "ClusterIP is internal and the default. NodePort and LoadBalancer also open it outside the cluster; ExternalName only aliases an outside DNS name.",
    },
    {
      id: "11-target-port-bug",
      type: "bug",
      prompt: "`api` pods have the label `app=api` and listen on 8080. Clients should call `api:80`. Which line is wrong?",
      lang: "yaml",
      lines: [
        "kind: Service",
        "metadata:",
        "  name: api",
        "spec:",
        "  selector:",
        "    app: api",
        "  ports:",
        "  - port: 80",
        "    targetPort: 80",
      ],
      answer: 8,
      explain: "`port: 80` is what clients call; `targetPort` must be the container's port, 8080. The endpoints are listed, but every connection is refused.",
    },
    {
      id: "11-no-endpoints",
      type: "quiz",
      prompt: "`k describe svc api` shows `Endpoints: <none>`. What's the likely cause?",
      options: [
        "The selector matches no Ready pod",
        "The `targetPort` is wrong",
        "There's no Ingress for it",
        "The Service type should be NodePort",
      ],
      answer: 0,
      explain: "Endpoints are the Ready pods that match the selector. A wrong targetPort still lists endpoints; connections to them just fail.",
    },
    {
      id: "11-dns-names",
      type: "multi",
      prompt: `A pod in namespace \`default\` must call Service \`api\` in \`${NS}\`. Which names work?`,
      options: [`\`api.${NS}\``, `\`api.${NS}.svc.cluster.local\``, "`api`", `\`${NS}.api\``],
      answers: [0, 1],
      explain: `\`api\` alone resolves in the caller's namespace, \`default\`. The order is service, then namespace.`,
    },
    {
      id: "11-ingress-cloze",
      type: "cloze",
      prompt: "Route `shop.example.com/api` and everything under it to Service `api` on port 80, served by the `nginx` class.",
      lang: "yaml",
      text: `spec:
  {{1}}: nginx
  rules:
  - host: shop.example.com
    http:
      paths:
      - path: /api
        pathType: {{2}}
        backend:
          service:
            name: api
            port:
              {{3}}: 80`,
      blanks: [{ answers: ["ingressClassName"] }, { answers: ["Prefix"] }, { answers: ["number"] }],
    },
    {
      id: "11-prefix-match",
      type: "quiz",
      prompt: "With `path: /api` and `pathType: Prefix`, which request path matches?",
      options: ["`/api/orders`", "`/apiv2`", "`/v1/api`", "`/API/orders`"],
      answer: 0,
      explain: "Prefix matches whole path elements: `/api` covers `/api` and `/api/…`, not `/apiv2`. Matching is case-sensitive and starts at the beginning.",
    },
    {
      id: "11-and-or",
      type: "quiz",
      prompt: "A policy on `api` has this rule. Which pods may connect?",
      code: {
        lang: "yaml",
        src: `ingress:
- from:
  - namespaceSelector:
      matchLabels:
        team: frontend
    podSelector:
      matchLabels:
        app: web`,
      },
      options: [
        "Pods labeled `app=web` in namespaces labeled `team=frontend`",
        "Any pod in `team=frontend` namespaces, plus `app=web` pods anywhere",
        "Any pod in `team=frontend` namespaces, plus `app=web` pods in the policy's namespace",
        "Only `app=web` pods in the policy's namespace",
      ],
      answer: 0,
      explain: "Both selectors sit in one list item, so both must match. With a dash before `podSelector` they'd be two items, and either one would allow.",
    },
    {
      id: "11-selector-kata",
      type: "kata",
      prompt: "Implement the label selector matching that Services, Deployments and NetworkPolicies use.",
      kataId: "selector-matches",
    },
    {
      id: "11-fc-fqdn",
      type: "flashcard",
      prompt: `Full DNS name of Service \`api\` in namespace \`${NS}\``,
      back: `\`api.${NS}.svc.cluster.local\``,
    },
    {
      id: "11-written-netpol",
      type: "written",
      prompt: `In \`${NS}\`, pods labeled \`app=api\` must accept traffic only from pods labeled \`app=web\` on port 8080, and may only send DNS queries. Write the NetworkPolicy and say how you'd test it.`,
      seconds: 300,
      model: `\`\`\`yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: api-lockdown
  namespace: ${NS}
spec:
  podSelector:
    matchLabels:
      app: api
  policyTypes: [Ingress, Egress]
  ingress:
  - from:
    - podSelector:
        matchLabels:
          app: web
    ports:
    - port: 8080
  egress:
  - ports:
    - port: 53
      protocol: UDP
    - port: 53
      protocol: TCP
\`\`\`
Test: from a pod labeled \`app=web\` (\`k run t --rm -it --labels=app=web --image=${BUSYBOX} -- wget -qO- -T2 api\`) it answers; from a pod without the label it times out.`,
      keyPoints: [
        "podSelector selects app=api in namespace shop",
        "policyTypes lists both Ingress and Egress",
        "Ingress allows from podSelector app=web on port 8080 only",
        "Egress allows port 53 on both UDP and TCP, nothing else",
        "Tests from a labeled and an unlabeled pod",
      ],
    },
  ],
};

export default level;
