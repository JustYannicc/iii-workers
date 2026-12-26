// The writes no backend carries yet, as they will run once one does: each contract's kept code
// (`<name>OnceCarried`), without the approval that goes in front of it. The hub serves their
// refusals instead (not-carried.ts); the tests run these behind the person's approval, on the
// contract as built. Once a backend carries one, its line moves to writes.ts with
// `requirePersonApproval` first, `refuses` goes from its contract, and the line its person reads is
// made with `asked` (lines.ts), since the one in describe.ts has no limit.
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import type {
  callsStart,
  chatsAdmins,
  chatsCreate,
  chatsLeave,
  chatsMembers,
  chatsStart,
  chatsUpdate,
  forward,
  locationsShare,
  NamedContact,
  peopleBlock,
  pin,
  pollsCreate,
  profileUpdate,
  report,
  storiesPost,
  typing,
} from "./contracts.ts";
import { bytesOf } from "./files.ts";
import { splitSame, tag } from "./ids.ts";
import { mayReadChat } from "./networks.ts";
import type { ProfileInput } from "./operations.ts";
import {
  answerOf,
  asAccount,
  inChat,
  plainInChat,
  withoutNetwork,
  withoutShown,
} from "./write.ts";

const withoutLookup = <P extends Pick<NamedContact, "name_lookup">>({
  name_lookup: _lookup,
  ...person
}: P) => person;

type MemberChanges = typeof chatsMembers.input.Type;
const everyoneNamed = (input: MemberChanges) => [
  ...(input.add ?? []),
  ...(input.remove ?? []),
];
const membersForBackend = (input: MemberChanges) => {
  const members = { ...input };
  if (input.add !== undefined) {
    members.add = input.add.map(withoutLookup);
  }
  if (input.remove !== undefined) {
    members.remove = input.remove.map(withoutLookup);
  }
  return members;
};

type In<S extends { readonly input: { readonly Type: unknown } }> =
  S["input"]["Type"];

export const membersOnceCarried = (input: In<typeof chatsMembers>) =>
  plainInChat(
    membersForBackend(input),
    (b) => b.members,
    "others",
    everyoneNamed(input)
  );

export const adminsOnceCarried = (input: In<typeof chatsAdmins>) =>
  plainInChat(
    membersForBackend(input),
    (b) => b.admins,
    "others",
    everyoneNamed(input)
  );

export const pollOnceCarried = (input: In<typeof pollsCreate>) =>
  plainInChat(input, (b) => b.poll, "others");

export const callOnceCarried = (input: In<typeof callsStart>) =>
  plainInChat(input, (b) => b.call, "others");

export const locationOnceCarried = (input: In<typeof locationsShare>) =>
  plainInChat(input, (b) => b.location, "others");

export const reportOnceCarried = (input: In<typeof report>) =>
  plainInChat(input, (b) => b.report, "others");

export const forwardOnceCarried = (input: In<typeof forward>) =>
  Effect.gen(function* forwarding() {
    // Into an open chat it would hand over a message of a closed one.
    yield* mayReadChat(input.from_chat);
    // Both chats belong to one backend, which gets the network's id of each.
    const { natives } = yield* splitSame([input.from_chat, input.chat]);
    const [fromChat = input.from_chat] = natives;
    const { answer } = yield* inChat(
      input,
      Effect.succeed({ ...withoutShown(input), from_chat: fromChat }),
      (b) => b.forward,
      "others"
    );
    return answer;
  });

export const startOnceCarried = (input: In<typeof chatsStart>) =>
  Effect.gen(function* starting() {
    const log = yield* EvlogLogger;
    log.set({ messages: { first_message: input.text !== undefined } });
    const { person } = input;
    const named = person.id === undefined ? [] : [{ ...person, id: person.id }];
    const { answer, backend } = yield* asAccount(
      input,
      Effect.succeed({
        ...withoutNetwork(input),
        person: withoutLookup(input.person),
      }),
      (b) => b.start,
      named
    );
    return { ...answer, chat: tag(backend).id(answer.chat) };
  });

export const createOnceCarried = (input: In<typeof chatsCreate>) =>
  Effect.gen(function* creating() {
    const log = yield* EvlogLogger;
    log.set({
      messages: {
        first_message: input.text !== undefined,
        people: input.people.length,
      },
    });
    const { answer, backend } = yield* asAccount(
      input,
      Effect.succeed({
        ...withoutNetwork(input),
        people: input.people.map(withoutLookup),
      }),
      (b) => b.create,
      input.people
    );
    return { chat: tag(backend).id(answer.chat) };
  });

export const storyOnceCarried = (input: In<typeof storiesPost>) =>
  Effect.gen(function* posting() {
    const { attachment, ...rest } = withoutNetwork(input);
    return yield* asAccount(
      input,
      bytesOf(attachment, "attachment").pipe(
        Effect.map((bytes) => ({ ...rest, attachment: bytes }))
      ),
      (b) => b.story
    ).pipe(Effect.map(answerOf));
  });

export const leaveOnceCarried = (input: In<typeof chatsLeave>) =>
  plainInChat(input, (b) => b.leave, "others");

export const pinOnceCarried = (input: In<typeof pin>) =>
  plainInChat(input, (b) => b.pin, "others");

export const blockOnceCarried = (input: In<typeof peopleBlock>) =>
  asAccount(
    input,
    Effect.succeed({
      ...withoutNetwork(input),
      person: withoutLookup(input.person),
    }),
    (b) => b.block,
    [input.person]
  ).pipe(Effect.map(answerOf));

export const profileOnceCarried = (input: In<typeof profileUpdate>) =>
  Effect.gen(function* changing() {
    const { photo, ...rest } = withoutNetwork(input);
    const native: Effect.Effect<
      typeof ProfileInput.Type,
      Effect.Error<ReturnType<typeof bytesOf>>,
      Effect.Services<ReturnType<typeof bytesOf>>
    > = photo === undefined
      ? Effect.succeed(rest)
      : bytesOf(photo, "photo").pipe(
          Effect.map(({ base64, mime_type }) => ({
            ...rest,
            photo: { base64, mime_type },
          }))
        );
    return yield* asAccount(input, native, (b) => b.profile).pipe(
      Effect.map(answerOf)
    );
  });

export const updateOnceCarried = (input: In<typeof chatsUpdate>) =>
  plainInChat(input, (b) => b.update, "others");

export const typingOnceCarried = (input: In<typeof typing>) =>
  plainInChat(input, (b) => b.typing, "others");
