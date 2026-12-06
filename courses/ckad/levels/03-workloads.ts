import type { Level } from "questie/authoring";
import { hl } from "questie/authoring";
import { API_IMAGE, BUSYBOX, NS } from "../samples";

// Objectives: explain how a Deployment owns ReplicaSets and pods, and keep its selector and template labels in
// sync; choose Deployment, StatefulSet, DaemonSet, Job or CronJob for a workload; write a Job with completions,
// parallelism, backoffLimit and activeDeadlineSeconds; write a CronJob schedule with concurrencyPolicy and
// history limits; run a CronJob's Job by hand.

const OWNERS = `flowchart LR
  D[Deployment api] --> RS[ReplicaSet api-7c9d8] --> P1[Pod api-7c9d8-x2k4p]
  RS --> P2[Pod api-7c9d8-m8q1z]
  RS --> P3[Pod api-7c9d8-t5w7c]`;

const DEPLOY = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
  namespace: ${NS}
spec:
  replicas: 3
  selector:
    matchLabels:
      app: api
  template:
    metadata:
      labels:
        app: api
    spec:
      containers:
      - name: api
        image: ${API_IMAGE}`;

const JOB = `apiVersion: batch/v1
kind: Job
metadata:
  name: report
spec:
  completions: 6
  parallelism: 2
  backoffLimit: 4
  activeDeadlineSeconds: 300
  ttlSecondsAfterFinished: 600
  template:
    spec:
      restartPolicy: Never
      containers:
      - name: report
        image: ${BUSYBOX}
        command: [sh, -c, "echo done"]`;

const CRON = `apiVersion: batch/v1
kind: CronJob
metadata:
  name: cleanup
spec:
  schedule: "*/15 * * * *"
  timeZone: Europe/Madrid
  concurrencyPolicy: Forbid
  successfulJobsHistoryLimit: 2
  failedJobsHistoryLimit: 1
  jobTemplate:
    spec:
      template:
        spec:
          restartPolicy: OnFailure
          containers:
          - name: cleanup
            image: ${BUSYBOX}
            command: [sh, -c, "date"]`;

const CRON_FIELDS = `# ┌ minute (0-59)
# │ ┌ hour (0-23)
# │ │ ┌ day of month (1-31)
# │ │ │ ┌ month (1-12)
# │ │ │ │ ┌ day of week (0-6, Sun=0)
  0 2 * * 1-5`;

const IMPERATIVE = `k create job report \\
  --image=${BUSYBOX} -- echo done

k create cronjob cleanup \\
  --image=${BUSYBOX} \\
  --schedule="*/15 * * * *" \\
  -- date

k create job cleanup-now \\
  --from=cronjob/cleanup`;

const KIND = `k create deploy api --replicas=3 \\
  --image=${API_IMAGE}
k get deploy,rs,po -l app=api
k delete po -l app=api --wait=false
k get po -l app=api -w
k apply -f report.yaml
k get job report -w`;

const level: Level = {
  id: "03-workloads",
  order: 3,
  title: "Deployments, Jobs and CronJobs",
  theory: [
    {
      title: "Deployment → ReplicaSet → Pods",
      tip: "The selector must match the template's labels, and it can't change later.",
      sources: [
        { title: "Deployments", url: "https://kubernetes.io/docs/concepts/workloads/controllers/deployment/" },
        { title: "ReplicaSet", url: "https://kubernetes.io/docs/concepts/workloads/controllers/replicaset/" },
      ],
      blocks: [
        { kind: "mermaid", src: OWNERS, caption: "Who owns whom" },
        { kind: "code", lang: "yaml", src: DEPLOY, title: "api.yaml", highlight: hl(DEPLOY, "matchLabels", "labels:") },
        {
          kind: "md",
          text: `- The Deployment creates a **ReplicaSet** per version of the pod template; the ReplicaSet keeps \`replicas\` pods alive.
- Delete a pod and the ReplicaSet makes a new one. Delete the Deployment and everything under it goes.
- \`spec.selector\` must match \`spec.template.metadata.labels\`, or the API rejects it. In \`apps/v1\` the selector is immutable.
- \`k scale deploy api --replicas=5\` changes the count; changing the template starts a rollout (level 8).`,
        },
      ],
    },
    {
      title: "Pick the workload",
      tip: "Ask: does it run forever, once, on a schedule, or once per node?",
      sources: [{ title: "Workload management", url: "https://kubernetes.io/docs/concepts/workloads/controllers/" }],
      blocks: [
        {
          kind: "md",
          text: `| Kind | Runs | Example |
|---|---|---|
| Deployment | Forever, interchangeable replicas | \`web\`, \`api\` |
| StatefulSet | Forever, stable names and one volume each | A database |
| DaemonSet | One pod per node | A log or metrics agent |
| Job | Until N pods succeed | A report, a migration |
| CronJob | A Job on a schedule | Nightly cleanup |`,
        },
        {
          kind: "drill",
          pairs: [
            { left: "Deployment", right: "Interchangeable replicas, forever" },
            { left: "StatefulSet", right: "Stable names and a volume each" },
            { left: "DaemonSet", right: "One pod per node" },
            { left: "Job", right: "Runs until N pods succeed" },
            { left: "CronJob", right: "A Job on a schedule" },
          ],
        },
      ],
    },
    {
      title: "Jobs run to completion",
      tip: "A Job's pods need `restartPolicy` Never or OnFailure.",
      sources: [{ title: "Jobs", url: "https://kubernetes.io/docs/concepts/workloads/controllers/job/" }],
      blocks: [
        { kind: "code", lang: "yaml", src: JOB, title: "report.yaml", highlight: hl(JOB, "completions", "parallelism", "backoffLimit", "activeDeadlineSeconds", "restartPolicy") },
        {
          kind: "md",
          text: `- **completions**: how many pods must succeed (default 1).
- **parallelism**: how many run at once (default 1).
- **backoffLimit**: retries before the Job is marked failed (default 6).
- **activeDeadlineSeconds**: a hard time limit for the whole Job; it wins over backoffLimit.
- **ttlSecondsAfterFinished**: delete the finished Job and its pods after this many seconds.
- \`restartPolicy: Always\` is rejected in a Job template.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "03-p-job-fields",
            type: "match",
            prompt: "Match each Job field to what it controls.",
            pairs: [
              { left: "`completions`", right: "Pods that must succeed" },
              { left: "`parallelism`", right: "Pods running at once" },
              { left: "`backoffLimit`", right: "Retries before failing" },
              { left: "`activeDeadlineSeconds`", right: "Time limit for the whole Job" },
            ],
          },
        },
      ],
    },
    {
      title: "CronJobs: a Job on a schedule",
      tip: "The Job's pod spec sits three levels down: jobTemplate.spec.template.spec.",
      sources: [{ title: "CronJob", url: "https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/" }],
      blocks: [
        { kind: "code", lang: "yaml", src: CRON, title: "cleanup.yaml", highlight: hl(CRON, "schedule", "concurrencyPolicy", "jobTemplate") },
        { kind: "code", lang: "text", src: CRON_FIELDS, title: "Five fields: 02:00, Monday to Friday" },
        {
          kind: "md",
          text: `- **concurrencyPolicy**: \`Allow\` (default) runs overlapping Jobs, \`Forbid\` won't start a run while the last one is still going (without \`startingDeadlineSeconds\`, the missed run starts as soon as the last one ends), \`Replace\` kills the old one and starts the new one.
- **successfulJobsHistoryLimit** / **failedJobsHistoryLimit**: finished Jobs to keep (defaults 3 and 1).
- **timeZone** takes a tz database name; without it the schedule uses the controller manager's time zone.
- **startingDeadlineSeconds**: a missed run is skipped if it can't start within this window.`,
        },
      ],
    },
    {
      title: "Create them from the command line",
      tip: "`--from=cronjob/<name>` runs a CronJob right now without waiting for the schedule.",
      sources: [
        { title: "kubectl create job", url: "https://kubernetes.io/docs/reference/kubectl/generated/kubectl_create/kubectl_create_job/" },
        { title: "kubectl create cronjob", url: "https://kubernetes.io/docs/reference/kubectl/generated/kubectl_create/kubectl_create_cronjob/" },
      ],
      blocks: [
        { kind: "code", lang: "bash", src: IMPERATIVE, title: "Job, CronJob, manual run", highlight: hl(IMPERATIVE, "--from=cronjob") },
        {
          kind: "md",
          text: `Unlike \`k run\`, \`create job\` and \`create cronjob\` put the words after \`--\` in the container's **command**. Neither has flags for completions, parallelism or concurrencyPolicy: add \`--dry-run=client -o yaml\`, then edit.`,
        },
      ],
    },
    {
      title: "Try it on kind",
      sources: [{ title: "Running automated tasks with a CronJob", url: "https://kubernetes.io/docs/tasks/job/automated-tasks-with-cron-jobs/" }],
      blocks: [
        { kind: "code", lang: "bash", src: KIND, title: "Self-healing and a Job" },
        {
          kind: "md",
          text: `Delete the pods and watch the ReplicaSet replace them with new names. Then run the Job above and watch \`COMPLETIONS\` go from \`0/6\` to \`6/6\`, two at a time.`,
        },
      ],
    },
  ],
  challenges: [
    {
      id: "03-pick-daemonset",
      type: "quiz",
      prompt: "A log agent must run exactly one pod on every node, including nodes added later. Which workload?",
      options: ["DaemonSet", "Deployment with one replica per node", "StatefulSet", "CronJob"],
      answer: 0,
      explain: "A DaemonSet schedules one pod per node and adds one when a node joins. A Deployment's replica count doesn't follow the node count.",
    },
    {
      id: "03-workload-sort",
      type: "sort",
      prompt: "Which workload fits?",
      buckets: ["Deployment", "Job", "CronJob", "DaemonSet"],
      items: [
        { text: "The `web` frontend", bucket: 0 },
        { text: "The `api` service", bucket: 0 },
        { text: "A one-off database migration", bucket: 1 },
        { text: "Render 6 reports, 2 at a time", bucket: 1 },
        { text: "Delete old sessions every night", bucket: 2 },
        { text: "A metrics exporter on every node", bucket: 3 },
      ],
      explain: "Long-running replicas: Deployment. Runs to completion: Job. On a schedule: CronJob. One per node: DaemonSet.",
    },
    {
      id: "03-selector-bug",
      type: "bug",
      prompt: "Goal: Deployment `api` manages pods labeled `app=api`. Which line makes the API reject it?",
      lang: "yaml",
      lines: [
        "spec:",
        "  replicas: 3",
        "  selector:",
        "    matchLabels:",
        "      app: api",
        "  template:",
        "    metadata:",
        "      labels:",
        "        app: web",
        "    spec:",
        "      containers:",
        "      - name: api",
        `        image: ${API_IMAGE}`,
      ],
      answer: 8,
      explain: "The template's labels must match the selector, or the API rejects the Deployment: `selector does not match template labels`.",
    },
    {
      id: "03-job-cloze",
      type: "cloze",
      prompt: "A Job must succeed 6 times, run 2 pods at once and give up after 4 retries.",
      lang: "yaml",
      text: `spec:
  {{1}}: 6
  {{2}}: 2
  {{3}}: 4
  template:
    spec:
      restartPolicy: {{4}}`,
      blanks: [
        { answers: ["completions"], exact: true },
        { answers: ["parallelism"], exact: true },
        { answers: ["backoffLimit"], exact: true },
        { answers: ["Never", "OnFailure"], exact: true },
      ],
    },
    {
      id: "03-restart-always",
      type: "multi",
      style: "truefalse",
      prompt: "A Job's pod template may use `restartPolicy: Always`.",
      options: ["True", "False"],
      answers: [1],
      explain: "Only `Never` and `OnFailure` are allowed. A pod that always restarts would never complete.",
    },
    {
      id: "03-cron-schedule",
      type: "quiz",
      prompt: "When does `schedule: \"0 2 * * 1-5\"` run?",
      options: ["At 02:00, Monday to Friday", "Every 2 minutes on weekdays", "At 00:02 on the 1st to 5th of each month", "At 02:00 every day from January to May"],
      answer: 0,
      explain: "The fields are minute, hour, day of month, month, day of week. `0 2` is 02:00, and `1-5` in the last field is Monday to Friday.",
    },
    {
      id: "03-forbid",
      type: "quiz",
      prompt: "`cleanup` runs every 15 minutes, and one run took 20 minutes. With `concurrencyPolicy: Forbid` and `startingDeadlineSeconds: 60`, what happens at the next tick?",
      options: [
        "That run is skipped; the next one starts on schedule",
        "A second Job starts alongside the first",
        "The running Job is killed and a new one starts",
        "The run is queued and starts when the first ends",
      ],
      answer: 0,
      explain: "`Forbid` skips the run. `Allow` (the default) would overlap them, and `Replace` would kill the running Job. Without `startingDeadlineSeconds`, the missed run would start as soon as the first Job ends.",
    },
    {
      id: "03-fc-from-cronjob",
      type: "flashcard",
      prompt: "Run CronJob `cleanup` now, as a Job called `cleanup-now`",
      back: "`k create job cleanup-now --from=cronjob/cleanup`",
    },
    {
      id: "03-written-cronjob",
      type: "written",
      prompt: `Task: in \`${NS}\`, create a CronJob \`cleanup\` that runs \`${BUSYBOX}\` with \`date\` every 15 minutes, never runs two at once, and keeps only 2 successful Jobs. Then trigger one run now. Give your commands and YAML edits.`,
      seconds: 240,
      model: `\`k -n ${NS} create cronjob cleanup --image=${BUSYBOX} --schedule="*/15 * * * *" --dry-run=client -o yaml -- date > cj.yaml\`. Under \`spec\` add \`concurrencyPolicy: Forbid\` and \`successfulJobsHistoryLimit: 2\`, then \`k apply -f cj.yaml\`. Run it now with \`k -n ${NS} create job cleanup-now --from=cronjob/cleanup\` and check with \`k -n ${NS} get cj,job,po\`.`,
      keyPoints: [
        "Schedule */15 * * * * in namespace shop with the busybox image running date",
        "concurrencyPolicy: Forbid under the CronJob spec",
        "successfulJobsHistoryLimit: 2 under the CronJob spec (not inside jobTemplate)",
        "Manual run with k create job --from=cronjob/cleanup and a check with get",
      ],
    },
    {
      id: "03-written-job",
      type: "written",
      prompt: `Task: in \`${NS}\`, create a Job \`report\` (\`${BUSYBOX}\`, command \`echo done\`) that must succeed 6 times, 2 pods at a time, fails after 4 retries, and is deleted 10 minutes after it finishes. Give the commands and fields.`,
      seconds: 200,
      model: `\`k -n ${NS} create job report --image=${BUSYBOX} --dry-run=client -o yaml -- echo done > job.yaml\`. Under the Job's \`spec\` add \`completions: 6\`, \`parallelism: 2\`, \`backoffLimit: 4\`, \`ttlSecondsAfterFinished: 600\`; the generated template already has \`restartPolicy: Never\`. \`k apply -f job.yaml\`, then \`k -n ${NS} get job report -w\` until \`6/6\`.`,
      keyPoints: [
        "Generates the Job with create job and a dry run in namespace shop",
        "completions: 6 and parallelism: 2 in the Job spec",
        "backoffLimit: 4 and ttlSecondsAfterFinished: 600",
        "Pod template uses restartPolicy Never or OnFailure, and the result is checked",
      ],
    },
  ],
};

export default level;
