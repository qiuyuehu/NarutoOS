package fixture
{
    import com.tencent.morefun.framework.apf.core.facade.Facade;
    import flash.events.Event;
    import flash.events.EventDispatcher;

    public class NativeCommand extends EventDispatcher
    {
        private var ended:Boolean;

        public function publish(type:String):void
        {
            Facade.getInstance().commandManager.dispatchEvent(new NativeEvent(type, null, this));
        }

        public function call():void
        {
            publish("commandRequest");
            publish("commandExecute");
            loadingEnd();
        }

        public function loadingEnd():void
        {
            dispatchEvent(new Event("loadingEnd"));
        }

        public function finish():void
        {
            ended = true;
            dispatchEvent(new Event("finish"));
        }

        public function faild():void
        {
            ended = true;
            dispatchEvent(new Event("faild"));
        }

        public function isFinish():Boolean { return ended; }
    }
}
