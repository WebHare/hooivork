# Hooivork terminal: rc file for /bin/bash (works with Apple's bash 3.2). Loaded with `bash --rcfile <this> -i`.
# Loads the user's own startup files, then adds shell integration: OSC 133 (prompt/command/output/exit markers),
# OSC 633;E (the command line) and OSC 7 (working directory). The terminal page uses these for its command log.

[ -f /etc/profile ] && . /etc/profile   # path_helper and /etc/bashrc, as for a login shell

if [ -f ~/.bash_profile ]; then
  . ~/.bash_profile
elif [ -f ~/.bashrc ]; then
  . ~/.bashrc
fi

# The user's profile may have set its own HISTFILE: each Hooivork session keeps its own history
if [ -n "$HOOIVORK_HISTFILE" ]; then
  HISTFILE=$HOOIVORK_HISTFILE
  history -c
  history -r
fi

__wt_osc() { printf '\033]%s\007' "$1"; }

__wt_precmd() {
  local ec=$?
  [ -n "$__wt_running" ] && __wt_osc "133;D;$ec"   # previous command finished
  __wt_running=
  history -a                                        # flush history so it survives a crash
  __wt_osc "7;file://${HOSTNAME}${PWD//%/%25}"      # working directory (Hooivork URL-decodes it)
  __wt_osc "133;A"                                  # prompt starts
}

__wt_preexec() {
  [ -n "$__wt_armed" ] || return       # only the first command after a prompt
  [ -n "$COMP_LINE" ] && return        # ignore tab completion
  __wt_armed=
  case "$BASH_COMMAND" in __wt_precmd*) return;; esac   # empty Enter
  local h num cmd pre
  h=$(HISTTIMEFORMAT= builtin history 1)                # the full line, $BASH_COMMAND only has the first simple command
  pre=${h%%[!0-9 ]*}; num=${pre// /}; cmd=${h#"$pre"}
  [ "$num" = "$__wt_histnum" ] && cmd=$BASH_COMMAND     # not added to history (ignorespace, ignoredups)
  __wt_histnum=$num
  cmd=${cmd//\\/\\\\}; cmd=${cmd//;/\\x3b}; cmd=${cmd//$'\n'/\\x0a}
  __wt_osc "633;E;$cmd"                                 # the command line
  __wt_osc "133;C"                                      # output starts
  __wt_running=1
}

PROMPT_COMMAND="__wt_precmd; ${PROMPT_COMMAND:+$PROMPT_COMMAND; }__wt_armed=1"
PS1="$PS1"'\[\033]133;B\007\]'
trap '__wt_preexec' DEBUG
