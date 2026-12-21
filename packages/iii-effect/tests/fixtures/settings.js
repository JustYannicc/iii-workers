/** @param {{ configForms: { register(id: string, form: () => string): void } }} host The console loading the form. */
export default function setup(host) {
  host.configForms.register("test-worker", () => "Report");
}
