"""What these jobs judge, as plain functions over the figures they print. Each returns what is wrong.

The jobs call them, and local/replay.py calls the same ones on a saved log. So a judgement can be tried without a pool.
"""


def check(wrong):
    if wrong:
        # A failed step prints no text of an error.
        print("WRONG:", wrong, flush=True)
    assert not wrong, wrong


def found(**faults):
    return [name.replace("_", " ") for name, fault in faults.items() if fault]


def load(kinds, gaps, bare, longest, *, allowed=(200, 503), says_when=True):
    return found(nobody_was_served=not kinds.get(200), an_answer_that_is_not_allowed=not set(kinds) <= {*allowed, 502},
                 # A request can meet an account in the moment its renewal closes it. Many of them are a fault.
                 too_many_refusals_without_a_time=says_when and bare > 2 + sum(kinds.values()) // 20,
                 nobody_was_served_for_too_long=any(gap > longest for gap in gaps.values()))


def exchanges(overlaps, odd):
    return found(two_renewals_of_one_account_at_once=overlaps, odd_requests_at_a_provider=odd)


def arrivals(arrived, sent, twice):
    return found(no_marker_arrived_so_nothing_was_checked=sent and not arrived, a_provider_got_a_request_twice=twice)


def waited(complete, after):
    """An answer that ends in time, and the seconds from its end to the renewal."""
    return found(the_answer_was_cut=not complete, the_renewal_did_not_wait=after < -1)


def cut(complete, ran):
    return found(an_endless_answer_was_not_cut=complete, cut_too_early=ran < 80, cut_too_late=ran > 200)


def out(accounts, expected):
    return found(not_exactly_the_expected_accounts_are_out=set(accounts) != set(expected))


def told_by_the_same_writer(listed, places, states, notices, texts):
    return found(the_report_does_not_list_the_lost_accounts={tuple(row) for row in listed or ()} != {(place, "lost") for place in places},
                 the_status_does_not_say_uncertain=set(states.values()) != {"uncertain"},
                 a_message_without_the_repair=not all("Disconnect it with pools admin disconnect, then sign in again" in line for line in notices),
                 a_second_wrong_message=any("Readings stale" in line for line in texts))


def told_by_the_next_writer(listed, places, states):
    return found(the_list_after_a_restart_does_not_name_the_lost_accounts={row[0] for row in listed or () if row[1] in ("lost", "unconfirmed")} != set(places),
                 the_status_does_not_say_uncertain=set(states.values()) != {"uncertain"})


def messages(waits, losses, told):
    """Minutes from each loss to its message. A loss counts after 3.5, then come one inventory and two of Watch's checks."""
    return found(not_one_message_for_each_loss=told != losses, a_message_came_too_late=any(not 0 < wait <= 7 for wait in waits))


def marked(seconds, accounts):
    """A claim counts as lost after 210 seconds. The writer looks every few seconds."""
    return found(not_every_loss_is_marked=len(seconds) != accounts, marked_too_late=any(value > 230 for value in seconds))


def repairs(back, wanted, alarmed, losses):
    return found(not_one_message_for_each_repair=back != wanted, a_loss_was_told_twice_or_never=alarmed != losses)


def emptied(new, gone, changed):
    """The store before and after the guide's block for one slot. The worker keeps a new record and drops the old one."""
    return found(not_exactly_one_new_empty_record=new != [True], more_than_one_record_is_gone=gone > 1, another_record_was_changed=changed)


def only_the_emptied(is_out, wanted, signed_in_again):
    return found(not_exactly_the_emptied_account_is_out=set(is_out) != set(wanted), an_account_had_to_sign_in_again=signed_in_again)


def stopped(result, after):
    """How the renewal ended that was under way at a planned stop, and how long after its TERM."""
    return found(the_renewal_did_not_end_well=result != "sent", it_ended_before_the_stop=after <= 0)


def alone(held, slot, state):
    return found(not_only_this_account_is_held=set(held) != {slot}, the_status_does_not_say_uncertain=state != "uncertain")


def stays_out(state, renewals, requests):
    return found(the_status_does_not_say_that_a_person_has_to_act=state != "uncertain", the_old_sign_in_was_used=renewals or requests)


def waits_for_the_store(is_out, status):
    return found(the_account_serves_without_its_record=not is_out,
                 the_status_does_not_say_to_leave_it_alone=status != {"state": "pending", "reason": "secret_store"})


def back_by_itself(asked, outcome):
    return found(the_provider_was_not_asked_exactly_once=asked != 1, the_journal_does_not_say_applied=outcome != "applied")


def no_all_clear(seen):
    return found(an_all_clear_although_the_account_is_out="cleared" in seen["said"],
                 the_account_is_not_named_as_lost=seen["report"] not in ("lost", "unconfirmed") or seen["status"] != "uncertain",
                 the_reader_has_forgotten_the_account="renewal" not in seen["reader"]["open"] or not seen["reader"]["reported"])


def reader(names):
    """Everything the outside reader said, in order. Other problems of the pool may come in between."""
    return found(not_exactly_one_all_clear_at_the_end=names.count("cleared") != 1 or names[-1] != "cleared",
                 the_account_was_not_reported_exactly_once=names.count("renewal") != 1,
                 not_the_course_this_step_wanted=names.count("recovered") != 1 or "renewal" not in names
                 or names.index("renewal") > names.index("recovered"))


def page(total, measured, without, upper, lefts, accounts):
    """One limit on the page beside the made-up balances of the accounts that have it. Bands of ten."""
    average = sum(lefts) / len(lefts)
    return found(not_every_account_is_measured=not measured == len(lefts) == total, accounts_without_the_limit=without != accounts - len(lefts),
                 the_band_does_not_fit=upper not in {-(-value // 10) * 10 for value in (average, average - 1)})
