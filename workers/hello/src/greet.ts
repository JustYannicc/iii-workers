export interface GreetInput {
  name: string;
}

export interface GreetOutput {
  message: string;
}

export const greet = (input: GreetInput): GreetOutput => ({
  message: `Hello, ${input.name}`,
});
