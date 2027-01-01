# approval-receipt

Checks that an answer given in approval-gate's name is the gate's. The gate signs what it answers with a key of the deployment, and a worker holds the public half: `approval-receipt.pub` in its working directory, or the file `APPROVAL_RECEIPT_KEY_FILE` names.

- `receiptKey`: that key as this process read it: `key`, `none` where no file is there and none was named, or `unusable`, with which nothing is approved.
- `verifies(key, signed, signature)`: whether the gate signed this receipt. [`person-approval`](../person-approval) asks it before a function acts.
- `signs(key, text, signature)`: the same over a text the caller built, for an answer of the gate's that is no receipt. `canonicalJson` (`approval-receipt/canonical`) writes it as the gate does.
- `freshNonce`: a value for one question to the gate, which the signed answer repeats.

Loading the package says on every function of the worker which key it checks with (`receipt_key`, and `receipt_key_id` when there is one).
