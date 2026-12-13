package
{
    import com.tencent.morefun.framework.apf.core.facade.Facade;
    import com.tencent.morefun.naruto.plugin.quiz.view.QuizPanel;
    import com.tencent.morefun.naruto.plugin.ui.box.BoxManager;
    import fixture.QuizWindow;
    import fixture.RemainingCases;
    import flash.display.MovieClip;
    import flash.display.Sprite;
    import flash.events.MouseEvent;
    import flash.external.ExternalInterface;
    import flash.text.TextField;
    import flash.utils.setTimeout;
    import narutoos.daily.BrQuizRun;
    import narutoos.daily.CnQuizRun;
    import narutoos.daily.IDailyTask;
    import task.commands.HrefEventCommand;

    public final class QuizWindowFixture extends Sprite
    {
        private static const PROMPT_HTML:String = "<b>10.Teste ninja?</b>";
        private static const ANSWERED:String = "select 10.Teste ninja?,submit 10.Teste ninja?";
        private static const INVALID_QUESTION:String = "abort:当前测验题号无效。";
        private static const PROBE:Boolean = CONFIG::expiryProbe;
        private var passes:Array = [];
        private var failures:Array = [];

        public function QuizWindowFixture()
        {
            ExternalInterface.addCallback("run", run);
        }

        private function run():String
        {
            Facade.getInstance();
            var cases:Array = [
                { label:"BR resumes an already open dynamic-name quiz", br:true, name:"baseBox17", opening:"already", clicks:ANSWERED, routes:0 },
                { label:"BR recognizes a dynamic-name quiz after open events", br:true, name:"baseBox18", opening:"events", clicks:ANSWERED, routes:1 },
                { label:"BR finds a dynamic-name quiz when the open events are missed", br:true, name:"baseBox19", opening:"poll", clicks:ANSWERED, routes:1 },
                { label:"CN recognizes the native quiz class on an open event", br:false, name:"baseBox17", opening:"events", clicks:ANSWERED, routes:1 },
                { label:"CN resumes the named native quiz", br:false, name:"QuizPanel", opening:"already", clicks:ANSWERED, routes:0 },
                { label:"ignores unrelated windows with either name and quiz-like content", br:true, name:"QuizPanel", opening:"unrelated", clicks:"", routes:1 }
            ];
            for each (var br:Boolean in [false, true])
            {
                var answerAfterRecovery:String = br ? ANSWERED : "";
                var finishBeforeRecovery:String = br ? "" : INVALID_QUESTION;
                var number:int = br ? 7 : 10;
                var fullwidthPrompt:String = number + "．Teste ninja?";
                var questions:Array = [
                    { label:"reads a fullwidth period in a formatted question", html:"<b>" + number + "</b>．<i>Teste ninja?</i>",
                        clicks:"select " + fullwidthPrompt + ",submit " + fullwidthPrompt, report:"忍者测验 " + number + "/10" },
                    { label:"keeps the selection when question markup and whitespace change",
                        afterSelect:"<i>10.Teste    ninja?</i>", clicks:"select 10.Teste ninja?,submit 10.Teste    ninja?",
                        report:"忍者测验 10/10" },
                    { label:"selects again for different text with the same number",
                        afterSelect:"<b>10.Outra pergunta?</b>", clicks:"select 10.Teste ninja?,select 10.Outra pergunta?,submit 10.Outra pergunta?" },
                    { label:br ? "waits for the absent question field to recover" : "aborts on an absent question field",
                        html:null, recover:br, clicks:answerAfterRecovery, finish:finishBeforeRecovery },
                    { label:br ? "waits for the invalid question number to recover" : "aborts on an invalid question number",
                        html:"<b>Teste ninja?</b>", recover:br, clicks:answerAfterRecovery, finish:finishBeforeRecovery }
                ];
                for each (var question:Object in questions)
                {
                    question.label = (br ? "BR " : "CN ") + question.label;
                    question.br = br;
                    question.name = br ? "baseBox20" : "QuizPanel";
                    question.opening = "already";
                    question.routes = 0;
                    cases.push(question);
                }
            }
            if (PROBE) cases = [];
            RemainingCases.append(cases, false, PROBE);
            RemainingCases.append(cases, true, PROBE);
            next(cases);
            return "started";
        }

        private function next(cases:Array):void
        {
            if (cases.length == 0)
            {
                ExternalInterface.call("quizWindowResult", JSON.stringify({passes:passes, failures:failures}));
                return;
            }

            var test:Object = cases.shift();
            var clicks:Array = [];
            var finishes:Array = [];
            var reports:Array = [];
            var routes:int = 0;
            HrefEventCommand.onNavigate = function():void { routes++; };
            var finished:Function = function(status:String, message:String):void
            {
                finishes.push(status + ":" + message);
            };
            var report:Function = function(message:String):void { reports.push(message); };
            var owner:Sprite = new Sprite();
            addChild(owner);
            var create:Function = function():IDailyTask
            {
                return test.br ? new BrQuizRun(owner, finished, report) : new CnQuizRun(owner, finished, report);
            };
            var runner:IDailyTask = create();

            var unrelated:Boolean = test.opening == "unrelated";
            var content:MovieClip = questionView(test, clicks);
            var panel:QuizWindow = unrelated ? new QuizWindow(test.name, content) : new QuizPanel(test.name, content);
            var stopped:Boolean = true;
            var restart:Function = function(reusePanel:Boolean):void
            {
                removeChild(owner);
                stopped = stopped && !runner.running;
                owner = new Sprite();
                addChild(owner);
                if (!reusePanel)
                {
                    removeChild(panel);
                    BoxManager.showingList = [];
                    show(new QuizPanel(test.name, questionView({br:test.br}, clicks)));
                }
                runner = create();
                runner.start();
                if (!reusePanel)
                {
                    announceOpen(panel);
                    BoxManager.dispathcer.dispatchEvent(new QuizBoxEvent("boxHided", panel));
                }
            };
            if (test.detach || test.cancel)
            {
                test.onSelect = function():void
                {
                    if (test.detach) removeChild(panel);
                    else
                    {
                        runner.cancel();
                        stopped = !runner.running;
                        restart(false);
                    }
                };
            }
            if (test.rebuild || test.advance)
            {
                test.onSubmit = function():void
                {
                    if (test.rebuild)
                    {
                        if (clicks.length != 2) return;
                        restart(true);
                        setTimeout(function():void
                        {
                            stopped = stopped && runner.running && clicks.length == 2 && reports.length == 2;
                            restart(false);
                        }, 500);
                    }
                    else if (clicks.length == 2)
                    {
                        announceOpen(panel);
                        announceOpen(panel);
                        setTimeout(function():void
                        {
                            content.leftText.text = test.br ? "Perguntas restantes: 0" : "剩余题目：0";
                            setQuestion(content.questionArea, PROMPT_HTML);
                        }, 400);
                    }
                    else settle(content, panel, clicks);
                };
            }
            if (unrelated)
            {
                show(new QuizWindow("baseBox23", questionView(test, clicks)));
                show(panel);
            }
            if (test.opening == "already") show(panel);
            runner.start();

            if (test.opening == "events" || test.opening == "poll")
            {
                setTimeout(function():void
                {
                    show(panel);
                    if (test.opening == "events") announceOpen(panel);
                }, 30);
            }
            else if (unrelated)
            {
                announceOpen(panel);
            }

            var waitedForRecovery:Boolean = true;
            if (test.wait)
            {
                setTimeout(function():void
                {
                    waitedForRecovery = runner.running && clicks.length == 0 && finishes.length == 0 && reports.length == 0;
                    if (test.advance) setRemaining(content, "Perguntas restantes: 1");
                }, PROBE ? 900 : 350);
            }
            if (test.recover)
            {
                setTimeout(function():void
                {
                    waitedForRecovery = runner.running && clicks.length == 0 && finishes.length == 0;
                    setQuestion(content.questionArea, PROMPT_HTML);
                }, 300);
            }

            setTimeout(function():void
            {
                var running:Boolean = runner.running;
                runner.cancel();
                var observed:Boolean = !PROBE || (content.observedRemaining === test.value &&
                    content.observedTimeout === (test.br ? 900000 : 60000));
                if (clicks.join() == test.clicks && routes == test.routes &&
                    finishes.join() == (test.finish || "") && waitedForRecovery && stopped &&
                    running == !Boolean(test.finish) && observed &&
                    (test.report == null || reports.join() == test.report))
                    passes.push(test.label);
                else failures.push(test.label + ": clicks [" + clicks.join() + "], navigation count " + routes +
                    ", finishes [" + finishes.join() + "], progress [" + reports.join() +
                    "], waited for recovery " + waitedForRecovery + ", running " + running + ", old HUD stopped " + stopped +
                    (PROBE ? ", observed " + content.observedRemaining + ", deadline " + content.observedTimeout : ""));
                BoxManager.showingList = [];
                removeChildren();
                next(cases);
            }, test.duration != null ? int(test.duration) : (test.recover ? 850 : 650));
        }

        private function settle(content:MovieClip, panel:QuizWindow, clicks:Array):void
        {
            var reward:MovieClip = new MovieClip();
            var claim:MovieClip = new MovieClip();
            claim.enabled = true;
            reward.rewardButton = claim;
            reward.addChild(claim);
            content.rewardArea = reward;
            content.addChild(reward);
            claim.addEventListener(MouseEvent.CLICK, function(event:MouseEvent):void
            {
                clicks.push("claim");
                claim.enabled = false;
            });
            content.closeButton = new Sprite();
            content.addChild(content.closeButton);
            content.closeButton.addEventListener(MouseEvent.CLICK, function(event:MouseEvent):void
            {
                clicks.push("close");
                removeChild(panel);
                BoxManager.dispathcer.dispatchEvent(new QuizBoxEvent("boxHided", panel));
            });
        }

        private function show(panel:QuizWindow):void
        {
            addChild(panel);
            BoxManager.showingList.push(panel);
        }

        private function announceOpen(panel:QuizWindow):void
        {
            panel.isShowing = false;
            BoxManager.dispathcer.dispatchEvent(new QuizBoxEvent("boxShow", panel));
            panel.isShowing = true;
            BoxManager.dispathcer.dispatchEvent(new QuizBoxEvent("boxShowed", panel));
        }

        private static function questionView(test:Object, clicks:Array):MovieClip
        {
            var content:MovieClip = new MovieClip();
            setRemaining(content, test.hasOwnProperty("left") ? test.left : (test.br ? "Perguntas restantes: 0" : "剩余题目：0"));
            content.rewardArea = null;
            content.startAnimation = null;
            content.nextAnimation = null;
            var area:MovieClip = new MovieClip();
            content.questionArea = area;
            content.addChild(area);
            setQuestion(area, test.hasOwnProperty("html") ? test.html : PROMPT_HTML);
            area.rightAnimation = null;
            area.wrongAnimation = null;
            area.timeOutAnimation = null;
            area.answer0 = new Sprite();
            area.commitButton = new Sprite();
            area.commitButton.addEventListener(MouseEvent.CLICK, function(event:MouseEvent):void
            {
                clicks.push("submit " + (area.questionText ? area.questionText.text : ""));
                if (test.onSubmit != null) test.onSubmit();
            });
            area.addChild(area.commitButton);
            area.addChild(new QuizTabBar(area.answer0, function():void
            {
                clicks.push("select " + (area.questionText ? area.questionText.text : ""));
                if (clicks.length == 1 && test.afterSelect) setQuestion(area, test.afterSelect);
                if (test.onSelect != null) test.onSelect();
            }));
            return content;
        }

        private static function setRemaining(content:MovieClip, value:String):void
        {
            content.leftText = value == null ? null : new TextField();
            if (value != null) content.leftText.text = value;
        }

        private static function setQuestion(area:MovieClip, html:String):void
        {
            if (html == null)
            {
                area.questionText = null;
                return;
            }
            if (area.questionText == null) area.questionText = new TextField();
            area.questionText.htmlText = html;
        }
    }
}

import fixture.QuizWindow;
import flash.display.MovieClip;
import flash.display.Sprite;
import flash.events.Event;
import flash.events.MouseEvent;

final class QuizTabBar extends Sprite
{
    private const answer:MovieClip = new MovieClip();
    public var selectedIndex:int = -1;

    public function QuizTabBar(firstSkin:Sprite, onSelect:Function)
    {
        answer.skin = firstSkin;
        answer.addEventListener(MouseEvent.CLICK, function(event:MouseEvent):void
        {
            selectedIndex = 0;
            onSelect();
        });
        addChild(answer);
    }

    public function getTabItemByIndex(index:int):Sprite
    {
        return index == 0 ? answer : null;
    }
}

final class QuizBoxEvent extends Event
{
    public var box:QuizWindow;

    public function QuizBoxEvent(type:String, box:QuizWindow)
    {
        super(type);
        this.box = box;
    }
}
