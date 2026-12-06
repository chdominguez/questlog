import type { Level } from "questie/authoring";
import { hl } from "questie/authoring";
import { API_IMAGE, BUSYBOX, CTX, NS, WEB_IMAGE } from "../samples";

// Objectives: work every task with the same loop and a time budget; switch to the task's context and namespace;
// generate YAML with imperative commands and --dry-run (args vs command included); find a field with kubectl
// explain; verify the result and recreate a pod whose fields can't be edited.

const LOOP = `flowchart LR
  R[Read task] --> C[Switch context] --> G[Generate YAML] --> E[Edit] --> A[Apply] --> V[Verify]
  V -.->|wrong| E`;

const CONTEXT = `k config get-contexts
k config use-context ${CTX}
k config set-context --current \\
  --namespace=${NS}
k config view --minify | grep namespace`;

const GENERATE = `export do="--dry-run=client -o yaml"

k run web --image=${WEB_IMAGE} \\
  --port=80 $do > web.yaml

k create deploy api --replicas=3 \\
  --image=${API_IMAGE} \\
  $do > api.yaml

k apply -f api.yaml`;

const GENERATED = `apiVersion: v1
kind: Pod
metadata:
  labels:
    run: web
  name: web
spec:
  containers:
  - image: ${WEB_IMAGE}
    name: web
    ports:
    - containerPort: 80`;

const ARGS = `# args: the image's ENTRYPOINT stays
k run a --image=${BUSYBOX} \\
  -- sleep 3600

# command: the ENTRYPOINT is replaced
k run b --image=${BUSYBOX} \\
  --command -- sleep 3600`;

const EXPLAIN = `k explain pod.spec.securityContext
k explain deploy.spec.strategy \\
  --recursive
k api-resources | grep -i netpol`;

const VERIFY = `k get po -l app=api -o wide
k describe po web
k run tmp --rm -it --restart=Never \\
  --image=${BUSYBOX} \\
  -- wget -qO- -T2 web`;

const REPLACE = `k get po web -o yaml > web.yaml
vim web.yaml
k replace --force -f web.yaml`;

const KIND = `kind create cluster --name ckad
alias k=kubectl
source <(kubectl completion bash)
complete -o default -F __start_kubectl k
k create ns ${NS}
k config set-context --current \\
  --namespace=${NS}`;

const level: Level = {
  id: "01-exam-kubectl",
  order: 1,
  title: "The exam and kubectl speed",
  theory: [
    {
      title: "Two hours, hands-on",
      tip: "Tasks you can do in two minutes come first. Flag the rest.",
      sources: [
        { title: "CKAD (Linux Foundation)", url: "https://training.linuxfoundation.org/certification/certified-kubernetes-application-developer-ckad/" },
        { title: "CNCF curriculum", url: "https://github.com/cncf/curriculum" },
        { title: "Tips for CKA and CKAD", url: "https://docs.linuxfoundation.org/tc-docs/certification/tips-cka-and-ckad" },
      ],
      blocks: [
        {
          kind: "md",
          text: `The CKAD is about **15–20 tasks in 2 hours**, solved in real clusters from a remote desktop with a terminal and Firefox. You may open the Kubernetes docs and the other sites on the allowed list. You pass at **66%**, and the registration includes one free retake and two killer.sh simulator sessions (as of 2026; check the Linux Foundation pages before you book).

| Domain | Weight |
|---|---|
| Application Environment, Configuration and Security | 25% |
| Application Design and Build | 20% |
| Application Deployment | 20% |
| Services and Networking | 20% |
| Application Observability and Maintenance | 15% |

Each task shows its weight. 120 minutes over 16 tasks is **~7 minutes** each: if a task is eating more, flag it and come back.`,
        },
        { kind: "mermaid", src: LOOP, caption: "The same loop for every task" },
      ],
    },
    {
      title: "Every task starts with its context",
      tip: "A perfect answer in the wrong cluster scores zero.",
      sources: [{ title: "kubectl quick reference", url: "https://kubernetes.io/docs/reference/kubectl/quick-reference/" }],
      blocks: [
        { kind: "code", lang: "bash", src: CONTEXT, title: "Switch cluster, then namespace", highlight: hl(CONTEXT, "use-context", "--namespace") },
        {
          kind: "md",
          text: `- A **context** is a cluster + user + default namespace. Each task names the one to use; run its command first.
- \`use-context\` switches **cluster**. \`set-context --current --namespace\` only changes the default **namespace**.
- When a task names a namespace, \`-n ${NS}\` on each command is just as good, and safer when you jump between tasks.`,
        },
      ],
    },
    {
      title: "Generate, don't type",
      tip: "kubectl writes the boilerplate; you only edit what the task asks for.",
      sources: [{ title: "kubectl quick reference", url: "https://kubernetes.io/docs/reference/kubectl/quick-reference/" }],
      blocks: [
        { kind: "code", lang: "bash", src: GENERATE, title: "Imperative commands + dry-run", highlight: hl(GENERATE, "export do") },
        {
          kind: "md",
          text: `\`--dry-run=client -o yaml\` prints the object **without creating it**. Save it, edit the fields the command has no flag for, then \`apply\`. Plain \`-o yaml\` without the dry run creates the object and prints it.

Generators worth knowing: \`run\` (pod), \`create deploy\`, \`create job\`, \`create cronjob\`, \`create cm\`, \`create secret generic\`, \`create sa\`, \`create role\`, \`create rolebinding\`, \`expose\`.`,
        },
        { kind: "code", lang: "yaml", src: GENERATED, title: "web.yaml (trimmed)", highlight: hl(GENERATED, "run: web") },
        {
          kind: "practice",
          challenge: {
            id: "01-p-dry-run",
            type: "cloze",
            prompt: "Print the pod's YAML without creating it.",
            lang: "bash",
            text: `k run web --image=${WEB_IMAGE} --dry-run={{1}} -o {{2}}`,
            blanks: [{ answers: ["client"] }, { answers: ["yaml"] }],
            bank: ["client", "server", "yaml", "wide"],
          },
        },
      ],
    },
    {
      title: "kubectl run: args or command",
      tip: "Everything after `--` is args, unless you add `--command`.",
      sources: [{ title: "Define a command and arguments", url: "https://kubernetes.io/docs/tasks/inject-data-application/define-command-argument-container/" }],
      blocks: [
        { kind: "code", lang: "bash", src: ARGS, title: "Same words, different field", highlight: hl(ARGS, "--command") },
        {
          kind: "md",
          text: `- Pod \`a\` gets \`args: [sleep, "3600"]\`: it **overrides the image's CMD** and keeps its ENTRYPOINT.
- Pod \`b\` gets \`command: [sleep, "3600"]\`: it **overrides the ENTRYPOINT**.
- busybox has no ENTRYPOINT, so both work here. With an image that has one (most app images), args are passed **to** it, and \`--command\` is what you want to run something else.`,
        },
      ],
    },
    {
      title: "Find a field without the browser",
      tip: "`kubectl explain` is faster than searching the docs for a field path.",
      sources: [{ title: "kubectl explain", url: "https://kubernetes.io/docs/reference/kubectl/generated/kubectl_explain/" }],
      blocks: [
        { kind: "code", lang: "bash", src: EXPLAIN, title: "Fields and resource names", highlight: hl(EXPLAIN, "--recursive") },
        {
          kind: "md",
          text: `- \`explain <path>\` prints the type and description of one field. \`--recursive\` prints the whole tree under it.
- \`api-resources\` lists every kind with its **short name**, API group and whether it is namespaced.
- For full YAML examples (NetworkPolicy, probes, volumes), the docs pages are still the best source: search kubernetes.io for the task's kind.`,
        },
      ],
    },
    {
      title: "Verify, and recreate when edit says no",
      tip: "An unchecked task is a guess.",
      sources: [{ title: "kubectl quick reference", url: "https://kubernetes.io/docs/reference/kubectl/quick-reference/" }],
      blocks: [
        { kind: "code", lang: "bash", src: VERIFY, title: "Check from outside and inside", highlight: hl(VERIFY, "--rm -it") },
        {
          kind: "drill",
          pairs: [
            { left: "`-o wide`", right: "Adds node and pod IP columns" },
            { left: "`--show-labels`", right: "Adds a labels column" },
            { left: "`-l app=api`", right: "Filters by label" },
            { left: "`-A`", right: "All namespaces" },
            { left: "`-w`", right: "Keeps watching for changes" },
          ],
        },
        { kind: "code", lang: "bash", src: REPLACE, title: "Recreate a pod", highlight: hl(REPLACE, "--force") },
        {
          kind: "md",
          text: `Most of a running pod's spec can't be changed. \`k edit\` rejects the change and saves your edit to a temp file (it prints the path). \`replace --force\` deletes the pod and creates it again from the file.`,
        },
      ],
    },
    {
      title: "Try it on kind",
      sources: [{ title: "kind quick start", url: "https://kind.sigs.k8s.io/docs/user/quick-start/" }],
      blocks: [
        { kind: "code", lang: "bash", src: KIND, title: "A practice cluster in one minute" },
        {
          kind: "md",
          text: `kind runs a cluster inside Docker. Every level ends with commands to try on it. The exam terminal already has \`k\` set up; set it up here so your fingers learn the same commands.`,
        },
      ],
    },
  ],
  challenges: [
    {
      id: "01-dry-run-flags",
      type: "quiz",
      prompt: "Which flags print a pod's YAML **without** creating the pod?",
      options: ["`--dry-run=client -o yaml`", "`-o yaml`", "`-o yaml --save-config`", "`--validate=strict -o yaml`"],
      answer: 0,
      explain: "Only the dry run stops kubectl from sending the create. `-o yaml` alone creates the pod and then prints it.",
    },
    {
      id: "01-short-names",
      type: "match",
      prompt: "Match each short name to its resource.",
      pairs: [
        { left: "`po`", right: "pods" },
        { left: "`deploy`", right: "deployments" },
        { left: "`svc`", right: "services" },
        { left: "`cm`", right: "configmaps" },
        { left: "`sa`", right: "serviceaccounts" },
        { left: "`netpol`", right: "networkpolicies" },
      ],
      explain: "`k api-resources` lists every short name.",
    },
    {
      id: "01-time-budget",
      type: "quiz",
      prompt: "You are 9 minutes into a 4% task and still stuck, with 12 tasks left. What do you do?",
      options: [
        "Flag it, move to the next task, come back at the end",
        "Keep going: leaving it unfinished scores zero",
        "Delete what you made so far, then move on",
        "Skip all low-weight tasks from now on",
      ],
      answer: 0,
      explain: "At ~7 minutes a task, one stuck task can cost you two easy ones. Leaving your partial work in place costs nothing.",
    },
    {
      id: "01-create-deploy",
      type: "cloze",
      prompt: "Generate a Deployment `api` with 3 replicas as YAML, without creating it.",
      lang: "bash",
      text: `k {{1}} deploy api --image=${API_IMAGE} --{{2}}=3 --dry-run={{3}} -o yaml`,
      blanks: [{ answers: ["create"] }, { answers: ["replicas"] }, { answers: ["client"] }],
    },
    {
      id: "01-args-or-command",
      type: "quiz",
      prompt: `What does \`k run a --image=${BUSYBOX} -- sleep 3600\` put in the container spec?`,
      options: ["`args: [sleep, \"3600\"]`", "`command: [sleep, \"3600\"]`", "`command: [sleep]` and `args: [\"3600\"]`"],
      answer: 0,
      explain: "Words after `--` become `args`. Only `--command` makes them the `command`, which replaces the image's ENTRYPOINT.",
    },
    {
      id: "01-task-loop",
      type: "order",
      prompt: "Put the steps of a task in order.",
      steps: [
        "Switch to the task's context",
        "Generate YAML with a dry run",
        "Edit the fields the command can't set",
        "Apply the file",
        "Verify with get, describe or a test pod",
      ],
      explain: "Context first, or the rest lands in the wrong cluster. Verify last, and go back to editing if it's wrong.",
    },
    {
      id: "01-namespace-bug",
      type: "bug",
      prompt: `Goal: make \`${NS}\` the default namespace for the current context, then deploy \`api\` and expose it. Which line is wrong?`,
      lang: "bash",
      lines: [
        `k config use-context ${NS}`,
        `k create deploy api \\`,
        `  --image=${API_IMAGE}`,
        "k scale deploy api --replicas=3",
        "k expose deploy api --port=80",
      ],
      answer: 0,
      explain: `\`use-context\` switches to a context called \`${NS}\`, and fails because there is none. Use \`k config set-context --current --namespace=${NS}\`.`,
    },
    {
      id: "01-replace-force",
      type: "quiz",
      prompt: "You must add `securityContext.runAsUser: 1000` to the running pod `web`, and `k edit` rejects the change. What's the fastest fix?",
      options: [
        "`k replace --force -f` the saved edit",
        "`k apply -f` the saved edit",
        "`k rollout restart pod web`",
        "`k patch pod web` with the same field",
      ],
      answer: 0,
      explain: "The field can't change on a running pod, so apply and patch fail the same way, and `rollout restart` only works on Deployments, StatefulSets and DaemonSets. `replace --force` deletes and recreates the pod.",
    },
    {
      id: "01-fc-explain",
      type: "flashcard",
      prompt: "Print every field under a Deployment's `spec.strategy`",
      back: "`k explain deploy.spec.strategy --recursive`",
    },
    {
      id: "01-written-sleeper",
      type: "written",
      prompt: `Task: in namespace \`${NS}\`, create a pod \`probe\` that runs \`${BUSYBOX}\` with the label \`tier=tools\` and runs \`sleep 3600\`. Give your commands and how you check the result.`,
      seconds: 150,
      model: `\`k -n ${NS} run probe --image=${BUSYBOX} --labels=tier=tools -- sleep 3600\`. The words after \`--\` become args, and busybox has no ENTRYPOINT, so the container runs \`sleep 3600\`. To check: \`k -n ${NS} get po probe --show-labels\` shows Running and \`tier=tools\`, and \`k -n ${NS} get po probe -o yaml | grep -A2 args\` shows the sleep.`,
      keyPoints: [
        `Targets namespace ${NS} (-n or set-context)`,
        "Uses kubectl run with the busybox image and --labels=tier=tools",
        "Passes sleep 3600 after -- (as args, or with --command)",
        "Verifies status and labels with get (--show-labels or -o yaml)",
      ],
    },
  ],
};

export default level;
