use strict;
use warnings;
use utf8;
use FindBin;
use lib "$FindBin::Bin/../lib";
use Hqtui;
use Encode qw(decode);
sub check {$_[0] or die $_[1];}
sub expect_error {my($f)=@_;eval {$f->();1} and die 'Expected native error';}
my $s=Hqtui::Scene->new(width=>40,height=>8);
my $ui=Hqtui::UI->new;
$ui->panel('Custom',sub {my($p)=@_;$p->text('Perl → 世界');$p->meter(.72,label=>'CPU');$p->table(['A','B'],[['one','two']]);});
$s->set($ui);my $text=$s->render;
check(index(decode('UTF-8',$text),'Perl → 世界')>=0,'UTF-8');
check($s->render('diff') eq '','unchanged frame');
expect_error(sub {$s->set({type=>'missing'})});
check($s->render eq $text,'failed update replaced tree');
expect_error(sub {$s->resize(-1,20)});expect_error(sub {$s->render('bad-format')});
$s->resize(20,4);my @lines=split(/\n/,$s->render);check(@lines==4,'resize');
$s->close;$s->close;expect_error(sub {$s->render});
expect_error(sub {Hqtui::Scene->new(theme=>'unknown')});
$s=Hqtui::Scene->new(width=>30,height=>9);$ui=Hqtui::UI->new;
$ui->slider(5,max=>10,label=>'vol')->choices(['One','Two'],chosen=>[1])->text_area('typed',size=>1)->markdown('# Title',size=>1);
$ui->scroll_area(Hqtui::markdown_lines('some **bold** 世界',width=>20),size=>1)->pixels(2,[0xff0000,'#00ff00',undef,'primary']);
$text=decode('UTF-8',$s->set($ui)->render);$s->close;
for my $part ('vol ━','( ) One','(●) Two',' typed','Title','some bold 世界','▀') {check(index($text,$part)>=0,'kit widgets');}
check(join(',',@{Hqtui::fuzzy_filter(['docs','src/main.ts'],'main')}) eq 'src/main.ts','fuzzy');
check(Hqtui::slider_key(4,'up',step=>2)==6 && !defined Hqtui::slider_key(4,'z'),'slider key');
check(Hqtui::choice_key(['a','b'],'down',index=>0)->{chosen}[0]==1,'choice key');
my $edited=Hqtui::text_area_key('日本',1,'enter',width=>9);
check($edited->{value} eq "日\n本" && $edited->{cursor}==2,'text area');
check(Hqtui::text_area_insert('ab',1,'x')->{value} eq 'axb','insert');
expect_error(sub {Hqtui::kit('missing')});
print "Perl: custom widgets, UTF-8, diff, errors, resize, ownership passed\n";
