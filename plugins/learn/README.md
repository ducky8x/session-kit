# learn

learn is a plugin in the session-kit marketplace with two study skills. Both work on whatever the chat has been about, a file you attached, or a topic you name.

- **learn-visual** draws one detailed diagram of the topic, numbers its parts, and explains each part in order: what it is and why it works that way. It ends with the spots people usually get wrong and a question to check that you can use the diagram.
- **learn-quiz** writes a short multiple-choice quiz, 5 to 8 questions by default, and asks them one at a time. After each answer it says whether you were right and why. At the end you get your score and a list of what to review.

## Install

In a Claude Code session, with the `ducky8x/session-kit` marketplace added:

```text
/plugin install learn@session-kit
```

From your shell, `claude plugin install learn@session-kit` does the same. In the desktop app, where `/plugin` doesn't run, click + next to the prompt box, then Plugins, add the `ducky8x/session-kit` marketplace if it isn't there yet, and add learn.

## Use

| Command | Or say |
| :- | :- |
| `/learn:learn-visual` | "show me", "help me picture this", "visualize what we covered" |
| `/learn:learn-quiz` | "quiz me", "test me", "check my understanding" |

Follow the command with a topic to pick one, such as `/learn:learn-quiz the Krebs cycle`. Each skill also answers to its bare name, `/learn-visual` or `/learn-quiz`, when no other skill uses that name.

learn-visual shows the diagram in the chat when the session can draw one there, and otherwise builds it as a page. learn-quiz asks its questions with Claude Code's multiple-choice prompt, and asks them as plain text when that prompt isn't available.

## License

MIT. See [LICENSE](../../LICENSE).
