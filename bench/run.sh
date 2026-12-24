echo $$ > directory.pid
export III_URL=ws://127.0.0.1:49721
exec ./workers/iii-directory/iii-directory >> directory.log 2>&1
