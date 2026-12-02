package
{
    import ai.def.AITypeDef;
    import base.ApplicationData;
    import com.tencent.morefun.framework.apf.core.facade.Facade;
    import com.tencent.morefun.naruto.plugin.hud.view.stateBar.StateBarView;
    import com.tencent.morefun.naruto.plugin.ui.box.BoxManager;
    import com.tencent.morefun.naruto.plugin.ui.layer.LayerManager;
    import def.BoxFlagDef;
    import def.ModelDef;
    import fixture.NativeBox;
    import fixture.NativeEvent;
    import flash.display.Sprite;
    import flash.events.Event;
    import flash.events.MouseEvent;
    import flash.external.ExternalInterface;
    import flash.utils.setTimeout;
    import narutoos.daily.DailyQueue;
    import narutoos.daily.DailyTaskFactory;
    import narutoos.daily.IDailyTask;
    import narutoos.daily.NativeReturnHome;
    import player.commands.RequestGohomeCommand;
    import serverProto.fight.FightStartType;
    import task.commands.HrefEventCommand;
    import task.defs.TaskTypeDef;
    import ui.naruto.StateBarUI;
    import user.def.UserStateDef;
    import world.SceneConfig;

    public final class QuizReturnHomeFixture extends Sprite
    {
        private static const HOME:int = 2015002;
        private static const WANTED_MAP:int = 2015003;
        private static const NPC_ROUTE:String = "cgoto,2015002,26000500";
        private static const OBSERVE_MS:int = 270;
        private var pending:Array;
        private const passes:Array = [];
        private const failures:Array = [];
        private const app:ApplicationData = ApplicationData.singleton;
        private var owner:Sprite;
        private var hud:StateBarUI;
        private var route:Array;
        private var request:RequestGohomeCommand;
        private var cover:NativeBox;
        private var clicks:int;
        private var canWalk:Boolean;
        private var home:NativeReturnHome;
        private var queue:DailyQueue;
        private var factory:DailyTaskFactory;
        private var results:Array;
        private var label:String;

        public function QuizReturnHomeFixture()
        {
            ExternalInterface.addCallback("run", run);
        }

        private function run():String
        {
            // Keep the game's reflective definitions in the fixture SWF.
            var definitions:Array = [AITypeDef.WANTED, BoxFlagDef.YES, ModelDef.TASK,
                FightStartType.FIGHT_START_TYPE_NPC, UserStateDef.ACTION_CAN_WALK_TO_DEST, TaskTypeDef.WANTED];
            pending = [
                ["native acknowledgment, target scene and all safe-state gates", waitForNativeReadiness],
                ["already home waits for safe state without clicking", alreadyHome],
                ["request failure stops the helper without retry", failedReceipt],
                ["missing acknowledgment times out without another click", missingReceipt],
                ["late acknowledgment after cancellation is ignored", cancelled],
                ["world-boss map does not click its reused activity-exit button", function():void { specialScene(SceneConfig.BOSS); }],
                ["rumor map does not click its reused activity-exit button", function():void { specialScene(SceneConfig.RUMOR); }],
                ["command manager cancels only the owned instance", function():void { stoppedCommand("commandCancel"); }],
                ["command manager fails only the owned instance", function():void { stoppedCommand("commandLoadError"); }],
                ["CN completed wanted returns home before one quiz route", function():void { queueWithReturn(false); }],
                ["BR completed wanted returns home before one quiz route", function():void { queueWithReturn(true); }],
                ["CN blocked wanted does not return home", function():void { queueWithoutReturn(false, false); }],
                ["BR blocked wanted does not return home", function():void { queueWithoutReturn(true, false); }],
                ["CN standalone quiz does not return home", function():void { queueWithoutReturn(false, true); }],
                ["BR standalone quiz does not return home", function():void { queueWithoutReturn(true, true); }],
                ["wanted followed by quiz already in the village does not click", queueAlreadyHome],
                ["completed wanted does not affect a new quiz round", nextRound],
            ];
            next();
            return "started";
        }

        private function next():void
        {
            if (pending.length == 0)
            {
                ExternalInterface.call("quizReturnHomeResult", JSON.stringify({passes:passes, failures:failures}));
                return;
            }
            var scenario:Array = pending.shift();
            label = String(scenario[0]);
            guard(function():void { reset(); scenario[1](); });
        }

        private function reset():void
        {
            if (queue != null) queue.cancel();
            if (home != null) home.cancel();
            removeChildren();
            owner = new Sprite();
            addChild(owner);
            var overlay:Sprite = new Sprite();
            addChild(overlay);
            BoxManager.owner = overlay;
            LayerManager.singleton.mainLayer = new Sprite();
            addChild(LayerManager.singleton.mainLayer);
            var stateBar:StateBarView = new StateBarView();
            stateBar.mouseEnabled = false; // native container; its children remain interactive.

            LayerManager.singleton.mainLayer.addChild(stateBar);
            hud = new StateBarUI();
            stateBar.addChild(hud);
            route = [];
            clicks = 0;
            request = null;
            cover = null;
            app.isFightLock = false;
            app.battle.isFighting = false;
            app.teamMember = app.teamIsJoined = false;
            app.teamMembers = [];
            app.task.wantedRemainderNum = 2;
            app.rows = [{state:0}];
            canWalk = true;
            app.selfInfo.state = {getFlagByName:function(name:String):Boolean { return canWalk; }};
            scene(WANTED_MAP, WANTED_MAP);
            hud.addEventListener(MouseEvent.CLICK, function(event:MouseEvent):void {
                var target:Sprite = event.target as Sprite;
                if (target == null || (target !== hud.gohome && target.parent !== hud.gohome)) return;
                clicks++;
                request = new RequestGohomeCommand();
                Facade.getInstance().commandManager.dispatchEvent(new NativeEvent("commandRequest", request));
            });
            HrefEventCommand.onNavigate = function(path:String, command:HrefEventCommand):Boolean {
                route.push(path);
                return false;
            };
            results = [];
        }

        private function scene(current:int, destination:int):void
        {
            app.globelInfo = {sceneId:current, sceneToId:destination};
        }

        private function startHome(timeout:int = 5000):void
        {
            home = new NativeReturnHome(owner, function(success:Boolean, message:String):void {
                results.push({success:success, message:message});
            }, function(message:String):void {}, null, timeout);
            home.start();
        }

        private function waitForNativeReadiness():void
        {
            startHome();
            after(function():void {
                assert(clicks == 1 && request != null, "one native click issues the return request");
                scene(HOME, HOME);
                request.dispatchEvent(new Event("loadingEnd"));
                new RequestGohomeCommand().dispatchEvent(new Event("finish"));
                after(function():void {
                    waiting("home scene and foreign/loaded acknowledgment are insufficient");
                    scene(WANTED_MAP, HOME);
                    request.dispatchEvent(new Event("finish"));
                    after(function():void {
                        waiting("accepted request does not prove destination is loaded");
                        scene(HOME, HOME);
                        app.isFightLock = true;
                        app.battle.isFighting = true;
                        canWalk = false;
                        cover = new NativeBox("UnrelatedModal", new Sprite());
                        BoxManager.show(cover);
                        after(function():void {
                            waiting("active controls block handoff");
                            app.isFightLock = false;
                            app.battle.isFighting = false;
                            canWalk = true;
                            after(function():void {
                                waiting("an unrelated modal still blocks handoff");
                                BoxManager.hide(cover);
                                after(function():void {
                                    success();
                                    assert(clicks == 1, "real return window was clicked once");
                                    pass();
                                });
                            });
                        });
                    });
                });
            });
        }

        private function alreadyHome():void
        {
            scene(HOME, HOME);
            app.isFightLock = true;
            startHome();
            after(function():void {
                assert(clicks == 0 && results.length == 0, "already in home avoids click but must wait for a walkable scene");
                app.isFightLock = false;
                after(function():void { success(); assert(clicks == 0, "skip without native request"); pass(); });
            });
        }

        private function failedReceipt():void
        {
            startHome();
            after(function():void {
                assert(request != null, "captured native request");
                request.dispatchEvent(new Event("faild"));
                scene(HOME, HOME);
                after(function():void {
                    assert(results.length == 1 && results[0].success === false && clicks == 1 && !home.running,
                        "failed native request must report failure once");
                    pass();
                });
            });
        }

        private function missingReceipt():void
        {
            startHome(650);
            after(function():void {
                assert(request != null, "captured native request");
                scene(HOME, HOME);
                after(function():void {
                    assert(results.length == 1 && results[0].success === false && clicks == 1 && !home.running,
                        "timeout without receipt reports failure without retry");
                    pass();
                }, 600);
            });
        }

        private function cancelled():void
        {
            startHome();
            after(function():void {
                assert(request != null, "captured native request");
                home.cancel();
                request.dispatchEvent(new Event("finish"));
                scene(HOME, HOME);
                after(function():void {
                    assert(clicks == 1 && results.length == 0 && !home.running, "cancelled helper cannot hand off");
                    pass();
                });
            });
        }

        private function specialScene(id:int):void
        {
            scene(id, id);
            startHome();
            after(function():void {
                assert(results.length == 1 && results[0].success === false && clicks == 0 && !home.running,
                    "special scene does not trigger the button's native activity-exit action");
                pass();
            });
        }

        private function stoppedCommand(type:String):void
        {
            startHome();
            after(function():void {
                assert(request != null, "captured native request");
                Facade.getInstance().commandManager.dispatchEvent(new NativeEvent(type, new RequestGohomeCommand()));
                waiting("unrelated stop event cannot end the return attempt");
                Facade.getInstance().commandManager.dispatchEvent(new NativeEvent(type, request));
                assert(results.length == 1 && results[0].success === false && !home.running,
                    "owned stop event aborts immediately");
                request.dispatchEvent(new Event("finish"));
                scene(HOME, HOME);
                after(function():void {
                    assert(results.length == 1 && clicks == 1, "late receipt after failure does not hand off or retry");
                    pass();
                });
            });
        }

        private function wantedComplete():void
        {
            app.task.wantedRemainderNum = 0;
            BoxManager.show(new NativeBox("WantedNpcDialog", new Sprite()));
        }

        private function startQueue(brazil:Boolean, ids:Array):void
        {
            factory = new DailyTaskFactory(brazil, owner);
            var windowProgress:Object = {};
            queue = new DailyQueue(function(id:String, done:Function, progress:Function, hasNext:Boolean):IDailyTask {
                return factory.create(id, done, progress, windowProgress);
            }, function(message:String):void {}, function(message:String):void { results.push(message); });
            factory.beginRound();
            queue.start(ids);
        }

        private function queueWithReturn(brazil:Boolean):void
        {
            wantedComplete();
            startQueue(brazil, ["wanted", "quiz"]);
            after(function():void {
                assert(clicks == 1 && request != null && route.length == 0, "factory starts return before any quiz route");
                scene(HOME, HOME);
                after(function():void {
                    assert(callbacksStillBlocked(), "home scene without wanted return acknowledgment still has no quiz request");
                    request.dispatchEvent(new Event("finish"));
                    after(function():void { quizOnce(); assert(clicks == 1, "home requested once"); pass(); });
                });
            });
        }

        private function queueWithoutReturn(brazil:Boolean, standalone:Boolean):void
        {
            app.teamMember = !standalone;
            startQueue(brazil, standalone ? ["quiz"] : ["wanted", "quiz"]);
            after(function():void { quizOnce(); assert(clicks == 0, "return is not applicable"); pass(); });
        }

        private function queueAlreadyHome():void
        {
            scene(HOME, HOME);
            wantedComplete();
            startQueue(false, ["wanted","quiz"]);
            after(function():void { quizOnce(); assert(clicks == 0, "no return click when already home"); pass(); });
        }

        private function nextRound():void
        {
            wantedComplete();
            startQueue(false, ["wanted"]);
            after(function():void {
                assert(results.length == 1 && String(results[0]).indexOf("通缉任务已经做完") >= 0 &&
                    !queue.running && clicks == 0, "wanted-only round completed without returning: " + results.join("|"));
                factory.beginRound();
                queue.start(["quiz"]);
                after(function():void { quizOnce(); assert(clicks == 0, "next round cannot inherit previous result"); pass(); });
            });
        }

        private function waiting(message:String):void
        {
            assert(results.length == 0 && clicks == 1 && home.running, message);
        }

        private function success():void
        {
            assert(results.length == 1 && results[0].success === true && !home.running,
                "helper completed once: " + JSON.stringify(results));
        }

        private function callbacksStillBlocked():Boolean { return route.length == 0 && clicks == 1 && queue.activeId == "quiz"; }

        private function quizOnce():void
        {
            assert(queue.activeId == "quiz" && route.length == 1 && route[0] == NPC_ROUTE,
                "expected exactly one native exam route: " + route.join("|") + " stage=" + queue.activeId + " " + results.join("|"));
        }

        private function after(fn:Function, delay:int = OBSERVE_MS):void
        {
            setTimeout(function():void { guard(fn); }, delay);
        }

        private function guard(fn:Function):void
        {
            try { fn(); }
            catch (error:Error)
            {
                failures.push(label + ": " + error.message);
                next();
            }
        }

        private function pass():void { passes.push(label); next(); }

        private static function assert(condition:Boolean, message:String):void
        {
            if (!condition) throw new Error(message);
        }
    }
}
