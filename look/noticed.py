# After break.py: each break has a test that has to be red, and nothing else about the archive may be.
import re,subprocess,sys
o=subprocess.run(['cargo','test','--locked','--all-features','--no-fail-fast','--lib'],capture_output=True,text=True); out=o.stdout+o.stderr
red={x.split('::')[-1] for x in re.findall(r'^test (\S+) \.\.\. FAILED',out,re.M)}
print(re.findall(r'^test result.*',out,re.M) or out[-3000:])
WANT={'a repeating rule':'what_it_still_watches_keeps_it_open','a message between look and archive':'a_message_between_the_look_and_the_archive_keeps_it_open',
'the wish outlives its turn':'a_turn_that_ends_with_work_in_the_background_keeps_its_chat_and_drops_the_wish','whoever wrote last':'whoever_wrote_last_in_a_turn_that_took_in_both',
'nobody marked it':'a_message_nobody_marked_as_the_persons_counts_as_an_event','a message after the call':'a_message_after_the_call_keeps_it_open','a failed last call':'a_failed_last_step_keeps_it_open',
'a draft':'something_unsent_keeps_it_open','a gate that does not answer':'a_read_that_fails_keeps_it_open','how the turn ended':'a_turn_that_did_not_end_by_itself_keeps_its_chat','a command in the background':'a_command_it_left_running_keeps_it_open',
'a message on its way':'a_message_on_its_way_keeps_it_open','a shell that is gone':'without_a_shell_no_command_runs','an end that fails':'an_end_that_fails_says_that_the_chat_stays'}
bad=[k for k,t in WANT.items() if t not in red]
for k,t in WANT.items(): print('noticed    ' if t in red else 'NOT NOTICED',k,'|',t)
stay={'the_description_is_short_and_says_who_asks','a_call_that_cannot_be_met_is_refused_with_its_reason'}&red
print('red though nothing touches it:',sorted(stay)); sys.exit(1 if bad or stay else 0)
