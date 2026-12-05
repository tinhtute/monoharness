#!/usr/bin/env perl
# bundle.pl — pack a fixture tree into one text file and unpack it byte for byte.
#   perl scripts/ci/bundle.pl pack DIR > FILE     every regular file under DIR, sorted
#   perl scripts/ci/bundle.pl unpack FILE DIR     recreate those files under DIR
# Format: per file, a header line "=== <relative path> <bytes> <mode>\n", the raw
# bytes, then one "\n". mode is 755 for executables, else 644.
use strict;
use warnings;
use File::Find;
use File::Path qw(make_path);
use File::Basename qw(dirname);

my ($cmd, @a) = @ARGV;
die "usage: bundle.pl pack DIR | unpack FILE DIR\n" unless $cmd;
binmode STDOUT;

if ($cmd eq 'pack') {
  my $dir = $a[0] // die "bundle.pl pack: DIR missing\n";
  my @files;
  find({ no_chdir => 1, wanted => sub { push @files, $_ if -f $_ } }, $dir);
  for my $f (sort map { substr($_, length($dir) + 1) } @files) {
    open(my $h, '<:raw', "$dir/$f") or die "bundle.pl: cannot read $f\n";
    local $/; my $d = <$h> // ''; close $h;
    die "bundle.pl: space in path $f\n" if $f =~ /\s/;
    printf "=== %s %d %s\n", $f, length($d), (-x "$dir/$f" ? '755' : '644');
    print $d, "\n";
  }
} elsif ($cmd eq 'unpack') {
  my ($file, $dir) = @a;
  die "bundle.pl unpack: FILE and DIR required\n" unless defined $dir;
  open(my $h, '<:raw', $file) or die "bundle.pl: cannot read $file\n";
  local $/; my $d = <$h>; close $h;
  my ($p, $n) = (0, 0);
  while ($p < length $d) {
    my $e = index($d, "\n", $p);
    die "bundle.pl: truncated header at byte $p\n" if $e < 0;
    my ($f, $len, $mode) = substr($d, $p, $e - $p) =~ /^=== (\S+) (\d+) (644|755)$/
      or die "bundle.pl: bad header at byte $p\n";
    die "bundle.pl: unsafe path $f\n" if $f =~ m{(^|/)\.\.(/|$)} || $f =~ m{^/};
    die "bundle.pl: truncated body of $f\n" if $e + 1 + $len + 1 > length $d || substr($d, $e + 1 + $len, 1) ne "\n";
    make_path(dirname("$dir/$f"));
    open(my $o, '>:raw', "$dir/$f") or die "bundle.pl: cannot write $f\n";
    print $o substr($d, $e + 1, $len); close $o;
    chmod oct($mode), "$dir/$f";
    $p = $e + 1 + $len + 1; $n++;
  }
  die "bundle.pl: $file holds no files\n" unless $n;
} else { die "bundle.pl: unknown command $cmd\n" }
