          response.writeHead(200, { "content-type": "text/event-stream" });
          if (existsSync(`${state}/slow-answer`)) {
            // One letter a second for 40 seconds, so an exit can change in the middle.
            const frame = (value) =>
              response.write(`data: ${JSON.stringify(value)}\n\n`);
            const part = { output_index: 0, content_index: 0, item_id: "m" };
            frame({
              type: "response.created",
              response: { id: "resp", created_at: 1, model: "gpt-5", status: "in_progress", output: [] },
            });
            frame({
              type: "response.output_item.added",
              output_index: 0,
              item: { type: "message", role: "assistant", id: "m", content: [] },
            });
            frame({
              type: "response.content_part.added",
              ...part,
              part: { type: "output_text", text: "" },
            });
            for (let i = 0; i < 40 && !response.destroyed; i += 1) {
              frame({ type: "response.output_text.delta", ...part, delta: "a" });
              await delay(1000);
            }
          }
