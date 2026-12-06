import { defineCourse } from "questie/authoring";
import examKubectl from "./levels/01-exam-kubectl";
import pods from "./levels/02-pods";
import workloads from "./levels/03-workloads";
import imagesStorage from "./levels/04-images-storage";
import config from "./levels/05-config";
import security from "./levels/06-security";
import resources from "./levels/07-resources";
import rollouts from "./levels/08-rollouts";
import helmKustomizeCrds from "./levels/09-helm-kustomize-crds";
import observability from "./levels/10-observability";
import networking from "./levels/11-networking";
import mock from "./levels/12-mock";
import parseQuantity from "./katas/parse-quantity";
import qosClass from "./katas/qos-class";
import selectorMatches from "./katas/selector-matches";

export default defineCourse({
  id: "ckad",
  title: "Kubernetes CKAD",
  lang: "en",
  summary: "Pods to NetworkPolicies at exam speed: kubectl, YAML and troubleshooting for the CKAD.",
  levels: [examKubectl, pods, workloads, imagesStorage, config, security, resources, rollouts, helmKustomizeCrds, observability, networking, mock],
  katas: [parseQuantity, qosClass, selectorMatches],
  mock: { title: "CKAD mock", seconds: 3600 },
  grader: {
    persona: `You are a CKAD examiner and senior platform engineer grading a candidate's answer to a hands-on Kubernetes task. The answer may be dictated: ignore typos and filler words.

- Judge it as if it were run against a real cluster: wrong field names, wrong nesting, wrong apiVersion or kind, a missing namespace, a wrong kubectl flag or a selector that matches nothing would fail the task, so they cost real points.
- Accept any approach that produces the right objects: imperative commands, \`--dry-run=client -o yaml\` plus edits, or full YAML. Reward the faster route and a verification step (get, describe, auth can-i, a test pod).
- Be relaxed about wording, ordering of fields and resource names the task didn't fix.
- score: 10 = would pass the task, nothing wrong; 7 = would pass with a minor slip; 5 = the right idea but a mistake that fails the task; 3 or less = the core object or command is missing or wrong.
- improved: the commands and YAML a strong candidate would type, with one line on how to verify, under 150 words.`,
  },
});
