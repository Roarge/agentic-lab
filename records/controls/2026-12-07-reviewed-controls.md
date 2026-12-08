# Reviewed controls, 7 December 2026

The form is that of [the record for 5 December 2026](2026-12-05-reviewed-controls.md). One control was handed to a reviewer to break twice, once in pull request 94 and once in the follow-up of pull request 97. The takeover of a handed-over review was attacked three times in pull request 99, and the type check of a planner's tests seven times in pull request 103.

## What a review handover carries

| | |
|---|---|
| Guards | That the row `Hand over the review` writes holds what an execution taking the review over reads and no more, with no copy of the writer's task or of the provider from `Prepare run` or `Assess the settling budget` (D-092, D-099, D-103) |
| Code | `Hand over the review`, `Pick one issue` and `Build the record` in `workflows/src/issue-to-pull-request.js`, with `workflows/test/after-the-tests.test.mjs` and `workflows/test/merge-and-update.test.mjs` |
| Built by | `claude-opus-5-5`, effort not recorded |
| Builder's tests at the end | Pull request 94 at `1fdeb87`: `after-the-tests.test.mjs` 29 cases, 12 of which fail on the source before it. Pull request 97 at `8566474`: the workflow tests 18 files, the services 519, 118, 518 and 104 tests, the policy tests 288 and the Python tests 243, all run locally |
| Attacked by | `claude-opus-5-5`, effort not recorded, given the code and the properties to break and not the builder's account of it |
| Passes | Two reviews, one of each pull request. The findings of the first went to GitHub issue 95 and were fixed in pull request 97, which the second review attacked |

### The review of pull request 94

| Defect | Severity | Fix |
|---|---|---|
| The handover kept the output of `Prepare run` whole, with `start_body`, which holds the writer's task, and `provider` | Not recorded | Pull request 97 keeps eight fields of `Prepare run` and three of `Assess the settling budget`, traced to every read on the takeover path, with a test that the handover holds neither the task nor the provider |
| The walk of what nodes read of the item before them caught only dot access to `$json` | Not recorded | The walk also finds bracket access and reads through `$input`, and fails on a read whose name cannot be known |
| The Fireworks case of `Anthropic model?` passed on the source before the fix | Not recorded | The case asserts that the left value is the provider, and fails on that source |

### The review of pull request 97

No blocking finding. Each new case was run against the source before it and failed there. Two errors of wording in D-103, a node named that does not exist and the stamp placed in the wrong node, were corrected at `9e70d34` before the merge. One point stays open: the walk does not look for the older forms `items[0]` and `$items()`, which no node on the walked path uses.

The change is deployed since 08:16 UTC on 7 December 2026, with `Issue to pull request` at version `b466b78e` and the workflow stamp `140f64a032fc61da`. n8n's export equals the committed one.

## The takeover of a handed-over review

| | |
|---|---|
| Guards | That an execution taking a review over marks its issue In Progress through Linear and goes on only on Linear's confirmation, reuses no gate answer from a row that did not ask, never leaves its issue In Progress with nothing at work on it, never tells Linear before the Run log holds the row of its attempt, and, when the Run log refuses that row, says what to put right and gives a row that counts the attempt once (D-092, D-104) |
| Code | `Pick one issue`, `Compose the gate`, `Build the record`, `Row first?`, `Report after the row?` and `Check the row` in `workflows/src/issue-to-pull-request.js`, with `workflows/test/takeover.test.mjs` |
| Built by | `claude-opus-5-5`, effort not recorded |
| Builder's tests at the end | Pull request 99 at `7a29606`: `takeover.test.mjs` 51 cases, of which 18 fail on the source before the pull request, 12 at `64b89e6` and 8 at `f889fba`. The workflow tests 19 files, the policy tests 288, `check-workflows.mjs` with no problem, and the Python tests and the checks CI runs, all run locally |
| Attacked by | `claude-opus-5-5`, effort not recorded, given the code and the properties to break and not the builder's account of it |
| Passes | Three, at `64b89e6`, `f889fba` and `7a29606`. The findings of each were fixed in the same pull request |

### The first pass, at `64b89e6`

| Defect | Severity | Fix |
|---|---|---|
| A takeover of a write that sent its issue back to Todo told Linear before its row was written, so a Run log that did not take the row left the issue in Todo with no row of the attempt and the handover at `reviewing` | Must fix | `Row first?` and `Report after the row?` send every takeover with a report down the path where the row comes first, with cases on the built graph that fail at `64b89e6` |
| The runbook and D-104 described what a failed takeover leaves as for a write alone, and as if a takeover's row kept Linear's answer | Nit | Both say what a write and an update each leave, and that a refused report shows as the error at `Check the report` |
| D-104 did not say that sending the issue round on a refused budget is deliberate, nor what it costs | Nit | D-104 says so, with the change a short ledger outage throws away and what bounds the repeat for an update |
| The change log said the test runs every node a takeover runs | Nit | The change log and D-104 name what the test runs, what it evaluates and what it is given |

### The second pass, at `f889fba`

| Defect | Severity | Fix |
|---|---|---|
| The row to enter that `Check the row` gives had no `review_of`, so a takeover row entered from it left the handover row counted as an attempt of its own, and the next attempt took a number one too high | Must fix | `review_of` is among the fields of every row to enter, with a case that enters the row from the error and finds the next attempt numbered 2 |
| `Check the row` named the handover row only for a takeover of a write that reported nothing else. An update, an attempt sent round and a weakened check took earlier branches, and an update gave no row to enter | Must fix | Every takeover's error names the handover row, says the report was not sent and where it would have put the issue, and gives the row to enter, with a case for each of six ends |
| The runbook's steps for a takeover stopped at `Check the row` did not work: setting the handover back to `review_due` leaves it behind the entered row, Backlog was the wrong place after a mark or budget, and the workspace was said to be removed | Must fix | The runbook separates a takeover that ended from one stopped at `Check the row`, and gives for the stop four steps that hold: enter the row with `review_of`, leave the handover row, remove the workspace, put the issue where the report would have |
| The case that an attempt which is no takeover still reports first used records without a report | Nit | It uses a write whose mark was not confirmed, which has a report |
| This record gave the builder's tests at `64b89e6` and did not name the reviewer | Nit | Both as above |
| D-104 left `Compose the gate` and `Hand over the review` out of the nodes the test runs | Nit | Both are named |

### The third pass, at `7a29606`

No defect in the code. The messages of `Check the row` for an attempt that is no takeover were the same as before apart from `review_of` at null, its read of `Parse configuration` was safe, and the next `Pick one issue` was the same for every end. The findings were in the runbook and this record, and the fixes change no code.

| Defect | Severity | Fix |
|---|---|---|
| The row to enter of a takeover holds no model, pseudonym, effort, figures of the run or columns of the gate, and once it names the handover row the results page and the routing table leave that row out, so entering it as it is would have taken the attempt's run, its cost and its gate out of both | Must fix | The runbook's first step for the stop says to copy those fields from the handover row, and that the review's own cost stays empty, as in any row the Run log refused |
| After a takeover that ended as `review_blocking` or `review_weakened_check`, the entered row had no `review_findings`, so the next writer would not have been told what the review found | Must fix | The same step says to copy `review_findings` from the output of `Build the record` in that execution |
| The steps for a row at `reviewing` with no execution running applied also to a handover row a later row names in `review_of`, where ending it by hand would undo the fourth step | Nit | The paragraph applies only while no later row names the row |
| The fourth step sent an update taken over to the steps for an update that is no takeover, which offer Todo with the label | Nit | The step says where the report of an update taken over puts the issue, and that those steps do not apply |
| This record gave no commit for the builder's tests and left the third pass blank | Nit | Both as above |

## The type check of a planner's tests

| | |
|---|---|
| Guards | That a set of agreed tests whose files have a type error no implementation can mend is never tagged, and that the planner is told within its run, while a sound set with errors that depend only on code under `nodes/` or `credentials/` is never refused (D-108) |
| Code | `services/runner/src/typecheck.ts`, with its use in `answers.ts`, `testsbefore.ts` and `runner.ts`, and `services/runner/test/typecheck.test.ts` |
| Built by | `claude-opus-5-5`, effort not recorded |
| Builder's tests at the end | Pull request 103 at `6ade67e`: the runner's 543 tests, the other services 519, 118 and 104, the policy tests 291, the workflow tests 19 files and the Python tests 243, all run locally. Every tag of agreed tests on the node's remote passed and `6e85d0be` was refused. At `dd813b9`: the runner's 555 tests, 37 tags passing and `6e85d0be` refused. At `a6cf604`: the runner's 556 tests, 38 tags passing, `6e85d0be` refused and every probe of the three reviews judged as below. At `3223854`: the same, with the fourth review's probes, ROA-28's first set `d979b731` refused as well. At `a11de98`: the same, with the fifth review's probes. At `63b7cd0`: the same, with the sixth review's probes, and `94b3f908` refused as well. The seventh pass changed no code |
| Attacked by | Model and effort not recorded, given the code and the properties to break and not the builder's account of it |
| Passes | Seven, at `6ade67e`, `dd813b9`, `aa5209d`, `a6cf604`, `3223854`, `a11de98` and `63b7cd0`. The findings of each were fixed in the same pull request |

### The review of pull request 103, at `6ade67e`

| Defect | Severity | Fix |
|---|---|---|
| A field not written yet, read by taking apart a value of the node's type, as `const { etag } = first!` or in a loop over `storedEntries(...)`, was the set's own, since the walk never read the value a pattern takes apart | Must fix | A member a type lacks is judged by the object's own type, its name and the call that gives it, whether read with a dot, with brackets or in a pattern |
| TS2554 for two extra arguments or more was the set's own, since the error then covers the call itself, which the walk only read as a parent | Must fix | A call at the error is read as a call |
| The return of a function of the node, given to a variable of another declared type, was the set's own, though the change may give the function that type | Must fix | At a variable's name or type the walk reads the value it is given, as a call when it is one |
| A project file that is not JSON, or that leaves out the set's files, gave a check that passed with nothing checked | Must fix | Either gives no verdict, `config_errors` or `set_not_in_project`, which ends the check before the tag as `tests_check_error` |
| A broken base or option of the default branch's configuration gave errors such as TS5097 in the set's files, counted as its own, so every set would be refused and its planner told to mend what it cannot touch | Must fix | An error of the configuration or an option, without a file or TS5000 to TS6999, gives no verdict, `config_errors` |
| A misspelt member of a library's type, as `expect(storedEntries({})).toHaveLenght(1)`, was explained by the node's type among its type arguments | Nit | A member is judged by the object's own type without its type arguments |
| A set that declares a library's module again raised errors in other files, which judged nothing | Nit | Errors outside that are there only with the set refuse it, found by building the program again without the set |
| `// @ts-nocheck` and `@ts-ignore` silence the set's errors | Nit | Not refused, since they silence the writer's check alike, and named in D-108 |
| A test of the runner removed a symbolic link with `rmSync`, which Node 24.11 refuses on the host | Nit | `unlinkSync` |
| The workflow words a `typecheck_` error as a suite that could not be read | Nit | Left as it is, since it is the workflow's text and the change does not touch the workflow. The runbook says how to read it |

### The review of pull request 103, at `dd813b9`

| Defect | Severity | Fix |
|---|---|---|
| A return of the node that the change gives another type was still the set's own wherever it was used inside an expression: in a sum, a comparison, a condition, an object, after `??` or `!`, or as an argument to a library or to the set's own helper. Nine forms were refused on the node's default branch at `1d2d23e5` | Must fix | The walk is replaced by one rule: any other error is explained when a name, a call or an expression in its statement resolves to a declaration of the implementation, functions inside the statement left unread, so a hook a library refuses stays the set's own |
| TS6133 and its kin, a name declared and never read under the node's `noUnusedLocals`, fell in the range taken for errors of the configuration, so the set's own mistake gave no verdict and the runbook sent a person to mend the default branch | Must fix | Only TS5000 to TS5999, errors without a file and errors of the options are the configuration's. TS6000 to TS6999 in a file of the set are the set's own, and the runbook's steps for `typecheck_config_errors` say how to tell the two apart |
| A name declared nowhere was explained by a value of the node beside it, as `undeclaredHelper(creditSource)` and `expect(isObject(storedEntries({}))).toBe(true)` | Must fix | TS2304, TS2552, TS2580 and TS2582 are always the set's own |
| Wrong keys or values for collections of the node's type, wrong arguments to library calls beside a value of the node, and misspelt members reached through the node pass | Nit | Kept as known gaps, named in D-108 with the reason the rule leans towards passing |

### The review of pull request 103, at `aa5209d`

| Defect | Severity | Fix |
|---|---|---|
| A return the change gives another type was still the set's own when a local, a field of the state typed `ReturnType<typeof ...>`, a helper of the set or a method of its world carried it to the error, as `const d = prepareDate(node, x)` and then `d!.getTime()` | Must fix | The walk is gone. The program is built a second time with every module under `nodes/` and `credentials/` a stand-in whose every export is `any`, and an error is the set's own only when it is there too |
| An object with a field the change adds was the set's own under a return type around it, as `function makeEntry(): StoredResponse { return { ..., etag } }`, `async later(): Promise<MetResponse>` or `vi.fn(async (): Promise<MetResponse> => ...)` | Must fix | The same second program, where `StoredResponse` and `MetResponse` are `any` |
| `ts.isFunctionLike` matched a function type, so type arguments such as `vi.fn<() => MetResponse>()` went unread | Nit | Gone with the walk |
| The gaps of the second pass, a wrong key for a `Map` of the node's type and a wrong argument to a library beside the node's value | Nit | Now the set's own, since they stay with the stand-in. A wrong value given where the node's type is asked for and a misspelt member reached through the node's value pass by design, named in D-108 |

### The review of pull request 103, at `a6cf604`

| Defect | Severity | Fix |
|---|---|---|
| A callback handed to a value of code not written yet had parameters of implicit `any` (TS7006, TS7031) in both programs, since a call of `any` is untyped, so it was the set's own: `alerts.filter((a) => ...)` on the return of a function not written yet, `forEach(({ id }) => ...)`, a callback in an object given to a dynamic import's value, `vi.mocked(newFn).mockImplementation((x) => x)`, `vi.fn<typeof newFn>((x) => x)` and `const f: NewType = (url) => ...` | Must fix | An error of implicit `any` (TS7005, TS7006, TS7019, TS7031, TS7034) that both programs have is the set's own only when a third stand-in, whose every export is a type that may be called, constructed, indexed, iterated and awaited and gives a callback parameters of its own type, has it as well |
| An array that starts empty and takes only values of code not written yet, read in a function, gave TS7034 and TS7005 | Not a defect | The same errors come when it takes strings, since the compiler cannot follow such an array into a function, so they are the set's own whatever the implementation is. The case is kept as the set's own, beside an array that is not read in a function and gives no error |
| A project file cut short before its last brace gave `set_not_in_project` and not `config_errors` | Nit | The parse's own diagnostics are read too, so it gives `config_errors` |
| A name that the set uses only as a string, as `vi.spyOn(store, 'onlyAsString')` or `store['x']` on a namespace import of a module of the node that exists, is not exported by the stand-in, so a sound set is refused while the module lacks that name, and an import of the bare directory `'../../../nodes'` is not replaced | Nit | Named in D-108 as known gaps |
| A set of some 33,000 names took 38.7 seconds | Nit | Left as it is. Before the tag a check that runs past its time gives no verdict, which never passes a set |

### The review of pull request 103, at `3223854`

| Defect | Severity | Fix |
|---|---|---|
| A member read on what `Array.from`, `Object.values`, `Object.entries` or `new Set` make of a value not written yet, as `Array.from(await pollAlerts(), (x) => x.id)`, was TS18046 on `unknown` in both programs, so a sound set was refused | Must fix | TS18046 is put to the third stand-in with the errors of implicit `any`. A member of a value the set declares `unknown` stays the set's own |
| `new Map(store.pairs).get('a')?.id` gives TS2339 on `{}` in every program | Nit | Named in D-108 as a known gap. TS2339 is not put to the third stand-in, since it is the error of every misspelt member |
| A set that names `Symbol`, `Iterator` or `AsyncIterator` had the stand-in export the name, which hid the global from the stand-in's own type, so a value not written yet was no longer iterable there | Nit | Those names are never exported |
| A set name `__RunnerValue` would have clashed with the stand-in's type, since names were left out only when they started with `__runner` in lower case | Nit | The type is `__runnerValue`, and names that start with `__runner` in any case are left out |
| The change log still said three reviews, D-108 said the third stand-in's default export is `any`, a comment said an array that only takes values not written yet is excused, and D-108 named `tests/ROA-28/v1` at `d979b731` as a tag after it was deleted | Nit | Corrected |
| Some 6,000 lines of callbacks ran the check out of memory at about 1 GB after about 26 seconds | Nit | Named in D-108 as a limit. Such a check gives no verdict, which before the tag never passes a set |

### The review of pull request 103, at `a11de98`

| Defect | Severity | Fix |
|---|---|---|
| A member read on an element that `Array.from`, `Object.values`, `Object.entries` or `new Set` make `unknown` of a value not written yet was still refused where what is read is not a name, as `Array.from(await pollAlerts())[0].id`, since the compiler then reports TS2571 and not TS18046. D-108, the change log and the runbook said such errors never refuse a set | Must fix | TS2571 is put to the third stand-in as well. A member of a value the set declares `unknown`, as `fn.mock.calls[0][0].id` on `vi.fn((x: unknown) => x)`, stays the set's own. The three texts now name the known gaps |
| A member read after `?.` on such an element, as `Object.values(feed.byId).find(() => true)?.id`, narrows `unknown` to `{}` and gives TS2339, which stays the set's own | Nit | The known gap in D-108 is widened from the `Map` case to every `?.` on such an element. TS2339 is not put to the third stand-in |
| The disk watch case of the runner failed once on the host at a load of about 9 | Nit | Left as it is, since `disk.ts` and its test are as on the default branch |

### The review of pull request 103, at `63b7cd0`

The code was found sound. TS2571 hides no broken set, and every earlier probe, every tag and the refused commits gave what was expected. The findings were of the text only.

| Defect | Severity | Fix |
|---|---|---|
| The known gap was wider than D-108, the change log and the runbook said: `!`, a truthiness check and destructuring narrow an element made `unknown` of code not written yet to `{}` as `?.` does, as `[0]!.id`, `.at(0)!.id`, `.find(...)!.id`, `[0]?.id`, `const { id } = Array.from(x)[0]` and `if (el) el.id`, each TS2339 and refused | Must fix | The three texts name every such narrowing and destructuring. TS2339 stays unchecked, for the reason D-108 gives. The runbook says what to do with a refusal outside the gaps |
| D-108 counted 34 merged issues and four open, though ROA-27 and ROA-34 had been merged | Nit | 36 merged and two open, ROA-75 and ROA-35 |
| D-108 said TS2571 comes "when what is read is not a name" | Nit | "when the value read from is not a name" |
| A value the set declares `unknown`, mixed with a value not written yet, as `(own ?? feed.x).id`, is `any` in every program | Nit | Named in D-108 |
