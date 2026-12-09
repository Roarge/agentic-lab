# When the issue should not go ahead as written

If you find that the issue should not go ahead as written, add `hold` to the plan, with a `kind` and a `reason`. The kind is `needs_answer` when the issue cannot be planned soundly without an answer from a person, and `too_complex` when the change is too complex for its implementer to make well alone. The reason says why in one or two plain sentences, at most 300 characters.

You still write and commit the tests and the notes, and hand over the whole plan as usual, with `hold` as one more field of it:

```
"hold": { "kind": "needs_answer or too_complex", "reason": "one or two plain sentences, at most 300 characters" }
```

Leave `hold` out when the issue can go ahead as written.
